import express from "express";
import { createServer as createViteServer } from "vite";
import * as cheerio from "cheerio";
import fetch from "node-fetch";
import path from "path";
import dotenv from "dotenv";
import { GoogleGenAI, Type } from "@google/genai";
import { setGlobalDispatcher, Agent, EnvHttpProxyAgent } from "undici";

dotenv.config();

// Configure Undici global dispatcher to prevent HeadersTimeoutError (default 30s)
// while preserving the runtime HTTP/HTTPS proxy configuration used for managed API keys.
const hasProxyEnv = Boolean(
  process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy
);

const timeoutOptions = {
  headersTimeout: 300_000, // 5 minutes
  bodyTimeout: 300_000,
  connectTimeout: 60_000,
};

setGlobalDispatcher(
  hasProxyEnv ? new EnvHttpProxyAgent(timeoutOptions) : new Agent(timeoutOptions)
);

function getGeminiApiKey(): string {
  const raw = process.env.GEMINI_API_KEY || process.env.API_KEY || "";
  return raw.trim().replace(/^["']|["']$/g, "").trim();
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 180_000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isApiKeyAuthError(err: any): { isAuthError: boolean; status: number } {
  const msg = String(err?.message || err || "");
  const status = Number(err?.status || err?.code || 0);
  if (
    msg.includes("API_KEY_INVALID") ||
    msg.includes("API key not valid") ||
    msg.includes("API_KEY_EXPIRED") ||
    (status === 400 && msg.toLowerCase().includes("api key"))
  ) {
    return { isAuthError: true, status: 400 };
  }
  if (
    status === 403 ||
    msg.includes("PERMISSION_DENIED") ||
    msg.includes("API_KEY_SERVICE_BLOCKED")
  ) {
    return { isAuthError: true, status: 403 };
  }
  return { isAuthError: false, status: 0 };
}

// Track temporarily exhausted or unavailable models so we skip them immediately instead of spamming failed retries
const modelCooldownUntil = new Map<string, number>();

interface QuotaInfo {
  isQuota: boolean;
  isDailyQuota: boolean;
  isUnavailableOnTier: boolean;
  cooldownMs: number;
  retryAfterSec: number;
}

function parseQuotaCooldown(err: any): QuotaInfo {
  const msg = String(err?.message || err || "");
  const status = err?.status || err?.code;
  const isQuota =
    status === 429 ||
    msg.includes("429") ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    msg.toLowerCase().includes("quota");

  if (!isQuota) {
    return {
      isQuota: false,
      isDailyQuota: false,
      isUnavailableOnTier: false,
      cooldownMs: 0,
      retryAfterSec: 0,
    };
  }

  const isUnavailableOnTier = msg.includes("limit: 0") || msg.includes("quotaValue\":\"0\"");
  const isPerMinute =
    msg.includes("PerMinute") ||
    msg.toLowerCase().includes("per minute") ||
    msg.includes("RPM") ||
    msg.includes("TPM");
  const isDailyExplicit =
    !isPerMinute &&
    (msg.includes("PerDay") ||
      msg.toLowerCase().includes("per day") ||
      msg.includes("Daily"));

  const retryJsonMatch = msg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  const retryTextMatch = msg.match(/retry in\s+(\d+(?:\.\d+)?)s/i);
  const parsedRetrySec = retryJsonMatch
    ? Math.ceil(Number(retryJsonMatch[1]))
    : retryTextMatch
    ? Math.ceil(Number(retryTextMatch[1]))
    : null;

  // Only treat as daily exhaustion when explicitly PerDay or retryDelay > 3 minutes (never solely because of "FreeTier")
  const isDailyQuota =
    isUnavailableOnTier ||
    isDailyExplicit ||
    (parsedRetrySec !== null && parsedRetrySec > 180);

  let delayMs: number;
  if (isDailyQuota) {
    const rawMs = parsedRetrySec ? parsedRetrySec * 1000 : 30 * 60_000;
    delayMs = Math.min(Math.max(rawMs, 10 * 60_000), 60 * 60_000);
  } else {
    const rawMs = parsedRetrySec ? parsedRetrySec * 1000 : 20_000;
    delayMs = Math.min(Math.max(rawMs, 5_000), 65_000);
  }

  return {
    isQuota: true,
    isDailyQuota,
    isUnavailableOnTier,
    cooldownMs: delayMs,
    retryAfterSec: Math.ceil(delayMs / 1000),
  };
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // Gemini API: Generate SEO Content
  app.post("/api/gemini/generate-seo", async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    const { productTitle, customStructure } = req.body;
    if (!productTitle) {
      return res.status(400).json({ success: false, error: "عنوان محصول الزامی است." });
    }

    const BOX_STYLE =
      "border: 1.5px solid #dc143c; border-radius: 14px; padding: 14px 12px; margin: 14px 0; background-color: #ffffff; letter-spacing: -0.3px; box-sizing: border-box;";
    const SUBTLE_BOX_STYLE =
      "border: 1px solid #ececec; border-radius: 12px; padding: 12px 14px; background-color: #ffffff; box-sizing: border-box;";
    const H2_STYLE =
      "color: #dc143c; margin: 0 0 12px 0; font-size: 18px; font-weight: normal; line-height: 1.5; border-bottom: 1px solid #f5c2cc; padding-bottom: 8px;";
    const H2_CLOSING_STYLE =
      "color: #dc143c; margin: 0 0 12px 0; font-size: 18px; font-weight: normal; line-height: 1.5; border-bottom: 2px solid #dc143c; padding-bottom: 8px;";
    const H3_STYLE =
      "color: #222222; margin: 0 0 6px 0; font-size: 15px; font-weight: normal; line-height: 1.55;";
    const SUBTITLE_STYLE =
      "color: #dc143c; font-weight: normal; font-size: 16px; margin: 0 0 10px 0; border-bottom: 1px solid #f5c2cc; padding-bottom: 6px;";
    const BADGE_STYLE =
      "display: inline-block; background-color: #fff0f3; color: #dc143c; border: 1px solid #f5c2cc; border-radius: 8px; padding: 3px 10px; font-size: 11px; font-weight: normal; margin-bottom: 6px; letter-spacing: 0;";

    const toPersianDigits = (num: number | string): string =>
      String(num).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);

    const renderSvgIcon = (name: string, color = "#dc143c", size = 18): string => {
      const paths: Record<string, string> = {
        layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
        palette: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>',
        sparkles: '<path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z"/><path d="M5 3v4"/><path d="M19 17v4"/><path d="M3 5h4"/><path d="M17 19h4"/>',
        users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
        check: '<polyline points="20 6 9 17 4 12"/>',
        checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/>',
        alert: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
        calendar: '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
        droplet: '<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>',
        hand: '<path d="M18 11V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0"/><path d="M14 10V4a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>',
        sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
        clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
        brush: '<path d="m9.06 11.9 8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08"/><path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z"/>',
        shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
        target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
        feather: '<path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" y1="8" x2="2" y2="22"/><line x1="17.5" y1="15" x2="9" y2="15"/>',
        leaf: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>',
        help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
        star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
      };
      const inner = paths[name] || paths.sparkles;
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" style="display: inline-block; vertical-align: middle; flex-shrink: 0;">${inner}</svg>`;
    };

    const escapeHtml = (text: string): string =>
      String(text || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    // Strip ALL HTML tags (including <strong>, <b>, etc.) and markdown bold/heading markers for plain headings/titles
    const stripTagsPlain = (text: string): string =>
      String(text || "")
        .replace(/<[^>]*>/g, "")
        .replace(/<[^>]*$/g, "")
        .replace(/\*\*|__/g, "")
        .replace(/^#+\s*/g, "")
        .replace(/\s{2,}/g, " ")
        .trim();

    const cleanHeadingText = (text: string): string => escapeHtml(stripTagsPlain(text));

    const sanitizeInlineStrong = (text: string): string => {
      const raw = String(text || "");
      const placeholders: string[] = [];
      // Preserve well-formed <strong>...</strong> spans, strip everything else including broken tags
      const withTokens = raw.replace(/<strong>([\s\S]*?)<\/strong>/gi, (_, inner) => {
        const cleanInner = escapeHtml(inner.replace(/<[^>]*>/g, "").trim());
        if (!cleanInner) return "";
        const idx = placeholders.length;
        placeholders.push(`<strong>${cleanInner}</strong>`);
        return `__STRONG_TOKEN_${idx}__`;
      });
      // Strip any other tags or incomplete trailing tags like "<h3 style="
      const stripped = withTokens
        .replace(/<[^>]*>/g, "")
        .replace(/<[^>]*$/g, "")
        .trim();
      let safe = escapeHtml(stripped);
      placeholders.forEach((html, idx) => {
        safe = safe.replace(`__STRONG_TOKEN_${idx}__`, html);
      });
      return safe;
    };

    const cleanReviewText = (text: string): string => {
      const cleaned = String(text || "")
        // Remove any accidental leading "نام گفت:" or "نام از شهر گفت:" prefix
        .replace(/^\s*(?:<strong>)?[^:«"]{2,35}\s+گفت\s*:?\s*(?:<\/strong>)?\s*/i, "")
        .trim();
      return sanitizeInlineStrong(cleaned);
    };

    const renderSectionHeader = (badge: string, headingText: string, iconName: string, isClosing = false): string => {
      return `<div style="margin-bottom: 12px;">
    <span style="${BADGE_STYLE}">${cleanHeadingText(badge)}</span>
    <h2 style="${isClosing ? H2_CLOSING_STYLE : H2_STYLE} display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">${renderSvgIcon(iconName, "#dc143c", 20)}<span>${cleanHeadingText(headingText)}</span></h2>
  </div>`;
    };

    const buildShortDescriptionHtml = (d: any): string => {
      const features = (Array.isArray(d.shortFeatures) ? d.shortFeatures : [])
        .map((item: string) => sanitizeInlineStrong(item))
        .filter(Boolean);
      const details = (Array.isArray(d.shortDetails) ? d.shortDetails : [])
        .filter((item: any) => item && item.label && item.value)
        .map(
          (item: any) =>
            `<li><strong>${cleanHeadingText(String(item.label).replace(/:$/, ""))}:</strong> ${sanitizeInlineStrong(item.value)}</li>`
        );

      return `<div style="border: 1.5px solid #dc143c; border-radius: 14px; padding: 10px 8px; margin: 12px 0; background-color: #ffffff; letter-spacing: -1.5px;">
  <p style="${SUBTITLE_STYLE}">ویژگی ها و خصوصیات</p>
  <ol style="margin: 0 0 16px 0; padding-right: 20px; line-height: 1.9;">
    ${features.map((f: string) => `<li>${f}</li>`).join("\n    ")}
  </ol>
  <p style="${SUBTITLE_STYLE}">جزئیات</p>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    ${details.join("\n    ")}
  </ul>
</div>`;
    };

    const buildQuickSpecsHtml = (d: any): string => {
      const specs = (Array.isArray(d.quickSpecs) ? d.quickSpecs : []).filter(
        (item: any) => item && item.label && item.value
      );
      if (specs.length === 0) return "";
      const defaultIcons = ["layers", "palette", "sparkles", "users"];
      const cards = specs
        .slice(0, 4)
        .map((s: any, idx: number) => {
          const icon = String(s.icon || defaultIcons[idx] || "sparkles");
          return `<div style="${SUBTLE_BOX_STYLE} display: flex; flex-direction: column; gap: 6px; min-width: 0; background-color: #fffbfc; border-color: #f2dfe4;">
      <div style="display: flex; align-items: center; gap: 6px; color: #737373; font-size: 12px; font-weight: bold;">
        ${renderSvgIcon(icon, "#dc143c", 16)}
        <span>${cleanHeadingText(s.label)}</span>
      </div>
      <div style="color: #171717; font-size: 14px; font-weight: bold; line-height: 1.65;">${sanitizeInlineStrong(s.value)}</div>
    </div>`;
        })
        .join("\n    ");

      return `<div style="${BOX_STYLE}">
  ${renderSectionHeader("۰۱ . شناسنامه سریع", d.quickSpecsHeading || "مشخصات کلیدی محصول در یک نگاه", "layers")}
  <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 155px), 1fr)); gap: 10px;">
    ${cards}
  </div>
</div>`;
    };

    const buildCompatibilityHtml = (d: any): string => {
      const items = (Array.isArray(d.compatibilityList) ? d.compatibilityList : []).filter(
        (item: any) => item && item.target && item.advice
      );
      if (items.length === 0) return "";

      const getStatusMeta = (rawStatus: string) => {
        const s = String(rawStatus || "").toLowerCase();
        if (s.includes("not") || s.includes("نامناسب") || s.includes("توصیه نمی")) {
          return {
            label: "مناسب نیست",
            color: "#b91c1c",
            bg: "#fef2f2",
            border: "#fecaca",
            accent: "#dc2626",
            icon: "alert",
          };
        }
        if (s.includes("caution") || s.includes("احتیاط") || s.includes("محدود")) {
          return {
            label: "با احتیاط",
            color: "#a16207",
            bg: "#fefce8",
            border: "#fde68a",
            accent: "#d97706",
            icon: "alert",
          };
        }
        return {
          label: "مناسب",
          color: "#15803d",
          bg: "#f0fdf4",
          border: "#bbf7d0",
          accent: "#16a34a",
          icon: "check",
        };
      };

      const cards = items
        .slice(0, 5)
        .map((item: any) => {
          const meta = getStatusMeta(item.status);
          return `<div style="background-color: #ffffff; border: 1px solid #ececec; border-right: 4px solid ${meta.accent}; border-radius: 12px; padding: 12px 14px; margin-bottom: 8px; box-sizing: border-box;">
      <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-bottom: 6px;">
        <span style="display: inline-block; background-color: #171717; color: #ffffff; border-radius: 999px; padding: 4px 12px; font-size: 12px; font-weight: bold;">${cleanHeadingText(item.target)}</span>
        <span style="display: inline-flex; align-items: center; gap: 4px; background-color: ${meta.bg}; color: ${meta.color}; border: 1px solid ${meta.border}; border-radius: 999px; padding: 3px 10px; font-size: 11px; font-weight: bold;">${renderSvgIcon(meta.icon, meta.color, 13)}<span>${meta.label}</span></span>
      </div>
      <p style="margin: 0; color: #333333; font-size: 13px; line-height: 1.85;">${sanitizeInlineStrong(item.advice)}</p>
    </div>`;
        })
        .join("\n    ");

      return `<div style="${BOX_STYLE}">
  ${renderSectionHeader("۰۲ . مناسب شما؟", d.compatibilityHeading || "به پوست شما می خورد؟", "users")}
  <p style="margin: 0 0 10px 0; font-size: 13px; color: #525252; line-height: 1.75;">بررسی سریع سازگاری این محصول برای انواع مختلف پوست، مو یا ناحیه مصرف:</p>
  <div style="background-color: #fafafa; border: 1px solid #efefef; border-radius: 12px; padding: 10px 10px 2px 10px; box-sizing: border-box;">
    ${cards}
  </div>
</div>`;
    };

    const buildVisualMetersHtml = (d: any): string => {
      const meters = (Array.isArray(d.visualMeters) ? d.visualMeters : []).filter(
        (m: any) => m && m.title && Array.isArray(m.options) && m.options.length >= 2 && m.description
      );
      if (meters.length === 0) return "";
      const defaultIcons = ["palette", "sparkles", "clock", "feather"];

      const cards = meters
        .slice(0, 4)
        .map((m: any, idx: number) => {
          const opts = m.options.slice(0, 3).map((o: string) => String(o || "").trim());
          const rawIdx = Number(m.activeIndex);
          const activeIndex = Number.isFinite(rawIdx) ? Math.min(Math.max(Math.round(rawIdx), 0), opts.length - 1) : 0;
          const activeLabel = opts[activeIndex] || opts[0];
          const icon = String(m.icon || defaultIcons[idx] || "sparkles");

          const segments = opts
            .map((optLabel: string, sIdx: number) => {
              const isActive = sIdx === activeIndex;
              return `<div style="flex: 1 1 0; min-width: 0; text-align: center; padding: 7px 4px; border-radius: 8px; font-size: 12px; font-weight: bold; background-color: ${
                isActive ? "#171717" : "#f3f4f6"
              }; color: ${isActive ? "#ffffff" : "#525252"}; line-height: 1.4; word-break: break-word;">${cleanHeadingText(
                optLabel
              )}</div>`;
            })
            .join("\n        ");

          return `<div style="${SUBTLE_BOX_STYLE} display: flex; flex-direction: column; gap: 10px; min-width: 0;">
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
        <h3 style="${H3_STYLE} margin: 0; display: inline-flex; align-items: center; gap: 6px; color: #171717; font-size: 14px;">
          ${renderSvgIcon(icon, "#dc143c", 16)}
          <span>${cleanHeadingText(m.title)}</span>
        </h3>
        <span style="color: #8c6d53; font-size: 12px; font-weight: normal; background-color: #faf5f0; border: 1px solid #ece3da; border-radius: 999px; padding: 2px 10px;">${cleanHeadingText(activeLabel)}</span>
      </div>
      <div style="display: flex; gap: 5px; background-color: #f9fafb; border: 1px solid #ececec; border-radius: 10px; padding: 4px; box-sizing: border-box;">
        ${segments}
      </div>
      <p style="margin: 0; color: #404040; font-size: 13px; line-height: 1.8;">${sanitizeInlineStrong(m.description)}</p>
    </div>`;
        })
        .join("\n    ");

      return `<div style="${BOX_STYLE}">
  ${renderSectionHeader("۰۳ . جلوه و عملکرد", d.visualMetersHeading || "رنگ، جلوه و ماندگاری", "sparkles")}
  <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: 10px;">
    ${cards}
  </div>
</div>`;
    };

    const buildIngredientsVisualHtml = (d: any): string => {
      const ingredients = (Array.isArray(d.ingredientsList) ? d.ingredientsList : []).filter(
        (item: any) => item && item.name && item.description
      );
      if (ingredients.length === 0) return "";

      const cards = ingredients
        .map(
          (item: any) => `<div style="${SUBTLE_BOX_STYLE} min-width: 0; background-color: #ffffff; border-color: #e9ecea;">
      <div style="display: flex; align-items: flex-start; gap: 8px;">
        <span style="margin-top: 2px; flex-shrink: 0;">${renderSvgIcon("checkCircle", "#15803d", 17)}</span>
        <div style="min-width: 0;">
          <h3 style="${H3_STYLE} color: #171717; font-size: 14px; margin: 0 0 4px 0;">${cleanHeadingText(
            String(item.name).replace(/:$/, "")
          )}</h3>
          <p style="margin: 0; color: #404040; font-size: 13px; line-height: 1.8;">${sanitizeInlineStrong(
            item.description
          )}</p>
        </div>
      </div>
    </div>`
        )
        .join("\n    ");

      const summaryHtml = d.ingredientsSummary
        ? `<p style="margin: 0 0 12px 0; color: #404040; font-size: 13px; line-height: 1.85;">${sanitizeInlineStrong(
            d.ingredientsSummary
          )}</p>`
        : "";

      const cautionHtml = d.ingredientsCaution
        ? `<div style="display: flex; align-items: flex-start; gap: 8px; background-color: #f9fafb; border: 1px solid #e5e7eb; border-right: 4px solid #d97706; border-radius: 10px; padding: 10px 12px; margin-top: 10px; box-sizing: border-box;">
    <span style="margin-top: 2px; flex-shrink: 0;">${renderSvgIcon("alert", "#d97706", 17)}</span>
    <p style="margin: 0; color: #374151; font-size: 13px; line-height: 1.8;">${sanitizeInlineStrong(
      d.ingredientsCaution
    )}</p>
  </div>`
        : "";

      const shelfLifeHtml = d.ingredientsShelfLife
        ? `<div style="display: flex; align-items: center; gap: 8px; background-color: #f9fafb; border: 1px solid #ececec; border-radius: 10px; padding: 10px 12px; margin-top: 8px; box-sizing: border-box;">
    ${renderSvgIcon("calendar", "#525252", 16)}
    <p style="margin: 0; color: #374151; font-size: 13px; line-height: 1.7;">${sanitizeInlineStrong(
      d.ingredientsShelfLife
    )}</p>
  </div>`
        : "";

      return `<div style="${BOX_STYLE}">
  ${renderSectionHeader("۰۵ . ترکیبات و حساسیت", d.ingredientsHeading || "ترکیبات و حساسیت", "leaf")}
  ${summaryHtml}
  <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: 10px;">
    ${cards}
  </div>
  ${cautionHtml}
  ${shelfLifeHtml}
</div>`;
    };

    const buildUsageStepsHtml = (d: any): string => {
      const steps = (Array.isArray(d.usageSteps) ? d.usageSteps : []).filter(
        (s: any) => s && s.title && s.description
      );
      const defaultIcons = ["layers", "droplet", "brush", "hand", "sun"];

      const stepsGridHtml =
        steps.length > 0
          ? `<div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 145px), 1fr)); gap: 10px; margin-top: 12px;">
    ${steps
      .slice(0, 5)
      .map((step: any, idx: number) => {
        const icon = String(step.icon || defaultIcons[idx] || "sparkles");
        return `<div style="${SUBTLE_BOX_STYLE} display: flex; flex-direction: column; gap: 8px; min-width: 0; background-color: #fffbfc; border-color: #f0e3e6;">
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
        <span style="display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 999px; background-color: #f3f4f6; color: #525252; font-size: 12px; font-weight: bold;">${toPersianDigits(
          idx + 1
        )}</span>
        ${renderSvgIcon(icon, "#8c5a3c", 20)}
      </div>
      <h3 style="${H3_STYLE} color: #171717; font-size: 14px; margin: 0;">${cleanHeadingText(step.title)}</h3>
      <p style="margin: 0; color: #404040; font-size: 12.5px; line-height: 1.8;">${sanitizeInlineStrong(
        step.description
      )}</p>
    </div>`;
      })
      .join("\n    ")}
  </div>`
          : "";

      return `<div style="${BOX_STYLE}">
  ${renderSectionHeader("۰۶ . روش استفاده", d.usageHeading || "روش استفاده", "hand")}
  <p style="margin: 0; line-height: 1.9; font-size: 14px; color: #333333;">${sanitizeInlineStrong(d.usageParagraph)}</p>
  ${stepsGridHtml}
</div>`;
    };

    const buildRoutineStepsHtml = (d: any): string => {
      const steps = (Array.isArray(d.routineSteps) ? d.routineSteps : []).filter(
        (s: any) => s && s.title && s.description
      );
      if (steps.length === 0) return "";

      const hasCurrent = steps.some((s: any) => Boolean(s.isCurrent));
      const cards = steps
        .slice(0, 5)
        .map((step: any, idx: number) => {
          const isCurrent = hasCurrent ? Boolean(step.isCurrent) : idx === Math.min(3, steps.length - 1);
          const tagText = stripTagsPlain(step.tag || step.title || "");
          return `<div style="border: ${
            isCurrent ? "2px solid #dc143c" : "1px solid #ececec"
          }; border-radius: 12px; padding: 12px; background-color: ${
            isCurrent ? "#fff8f9" : "#ffffff"
          }; display: flex; flex-direction: column; justify-content: space-between; gap: 8px; min-width: 0; box-sizing: border-box;">
      <div>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 8px;">
          <span style="display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 999px; background-color: ${
            isCurrent ? "#171717" : "#a3a3a3"
          }; color: #ffffff; font-size: 12px; font-weight: normal;">${toPersianDigits(idx + 1)}</span>
          ${isCurrent ? renderSvgIcon("star", "#dc143c", 16) : renderSvgIcon("check", "#a3a3a3", 14)}
        </div>
        <div style="color: #737373; font-size: 11px; margin-bottom: 2px;">${cleanHeadingText(step.stage)}</div>
        <h3 style="${H3_STYLE} color: #171717; font-size: 14px; margin: 0 0 6px 0;">${cleanHeadingText(step.title)}</h3>
        <p style="margin: 0; color: #404040; font-size: 12.5px; line-height: 1.75;">${sanitizeInlineStrong(
          step.description
        )}</p>
      </div>
      <div style="margin-top: 4px;">
        <span style="display: inline-block; background-color: ${
          isCurrent ? "#171717" : "#f3f4f6"
        }; color: ${
            isCurrent ? "#ffffff" : "#525252"
          }; border-radius: 999px; padding: 4px 12px; font-size: 11px; font-weight: normal;">${escapeHtml(
            isCurrent ? "همین محصول" : tagText
          )}</span>
      </div>
    </div>`;
        })
        .join("\n    ");

      return `<div style="${BOX_STYLE}">
  ${renderSectionHeader("۰۷ . جای آن در روتین", d.routineHeading || "جای این محصول در روتین", "target")}
  <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 145px), 1fr)); gap: 10px;">
    ${cards}
  </div>
</div>`;
    };

    const buildLongDescriptionHtml = (d: any): string => {
      const properties = (Array.isArray(d.propertiesList) ? d.propertiesList : [])
        .map((item: string) => sanitizeInlineStrong(item))
        .filter(Boolean);
      const results = (Array.isArray(d.resultsList) ? d.resultsList : [])
        .map((item: string) => sanitizeInlineStrong(item))
        .filter(Boolean);
      const reviews = (Array.isArray(d.reviewsList) ? d.reviewsList : [])
        .map((item: string) => cleanReviewText(item))
        .filter(Boolean);
      const faqs = (Array.isArray(d.faqs) ? d.faqs : []).filter(
        (item: any) => item && stripTagsPlain(item.question) && String(item.answer || "").trim()
      );

      const faqCardsHtml = faqs
        .map((faq: any, i: number) => {
          const mb = i === faqs.length - 1 ? "0" : "10px";
          return `<div style="background-color: #fff8f9; border: 1px solid #f5c2cc; border-right: 4px solid #dc143c; border-radius: 10px; padding: 12px 14px; margin-bottom: ${mb}; box-sizing: border-box;">
    <h3 style="${H3_STYLE} font-size: 14.5px; display: flex; align-items: flex-start; gap: 6px; line-height: 1.6;">
      <span style="display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 22px; border-radius: 999px; background-color: #dc143c; color: #ffffff; font-size: 11px; font-weight: normal; margin-top: 1px;">${toPersianDigits(
        i + 1
      )}</span>
      <span>${cleanHeadingText(faq.question)}</span>
    </h3>
    <p style="margin: 0; color: #333333; font-size: 13.5px; line-height: 1.85; padding-right: 28px;">${sanitizeInlineStrong(
      faq.answer
    )}</p>
  </div>`;
        })
        .join("\n  ");

      return `<div style="${BOX_STYLE}">
  <p style="line-height: 1.9; margin: 0 0 12px 0;">${sanitizeInlineStrong(d.introParagraph1)}</p>
  <p style="line-height: 1.9; margin: 0;">${sanitizeInlineStrong(d.introParagraph2)}</p>
</div>

${buildQuickSpecsHtml(d)}

${buildCompatibilityHtml(d)}

${buildVisualMetersHtml(d)}

<div style="${BOX_STYLE}">
  ${renderSectionHeader("۰۴ . ویژگی ها و نتایج", d.propertiesHeading || "خواص و ویژگی های محصول", "sparkles")}
  <ul style="margin: 0 0 16px 0; padding-right: 20px; line-height: 1.9;">
    ${properties.map((p: string) => `<li>${p}</li>`).join("\n    ")}
  </ul>
  <h3 style="${H3_STYLE} color: #dc143c; margin: 12px 0 8px 0; font-size: 16px; border-top: 1px dashed #f5c2cc; padding-top: 10px;">${cleanHeadingText(
    d.resultsHeading
  )}</h3>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    ${results.map((r: string) => `<li>${r}</li>`).join("\n    ")}
  </ul>
</div>

<div style="${BOX_STYLE}">
  ${renderSectionHeader("تجربه خریداران", d.reviewsHeading || "نظرات کاربران و خریداران محصول", "users")}
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    ${reviews.map((rev: string) => `<li>${rev}</li>`).join("\n    ")}
  </ul>
</div>

${buildIngredientsVisualHtml(d)}

${buildUsageStepsHtml(d)}

${buildRoutineStepsHtml(d)}

<div style="${BOX_STYLE}">
  <h2 style="${H2_STYLE} display: flex; align-items: center; gap: 8px;">${renderSvgIcon("clock", "#dc143c", 19)}<span>زمان استفاده و ناحیه قابل استفاده</span></h2>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    <li><strong>زمان استفاده:</strong> ${sanitizeInlineStrong(d.usageTime)}</li>
    <li><strong>ناحیه قابل استفاده:</strong> ${sanitizeInlineStrong(d.usageArea)}</li>
  </ul>
</div>

<div style="${BOX_STYLE}">
  ${renderSectionHeader("۰۸ . پرسش های پرتکرار", d.faqHeading || "برخی از سوالات شما قبل از خرید", "help")}
  ${faqCardsHtml}
</div>

<div style="${BOX_STYLE}">
  ${renderSectionHeader("خرید اورجینال", d.closingHeading || "خرید محصول با قیمت عالی از فروشگاه لوازم آرایشی تیروژ", "shield", true)}
  <p style="margin: 0; line-height: 1.9;">${sanitizeInlineStrong(d.closingParagraph)}</p>
</div>`;
    };

    const customNotes =
      customStructure &&
      typeof customStructure === "string" &&
      customStructure.trim().length > 10 &&
      !customStructure.includes("برخی از سوالات شما قبل از خرید") &&
      !customStructure.includes("۰۱ . شناسنامه سریع")
        ? `\nADDITIONAL USER STRUCTURE NOTES:\n${customStructure.trim()}\n`
        : "";

    const systemInstruction = `
You are a veteran Iranian skincare, haircare, and beauty content specialist writing product descriptions for "Tiroojh" (فروشگاه لوازم آرایش تیروژ - tiroojh.com).
Your writing must read 100% like an experienced human specialist wrote it — natural, trustworthy, concise, expert yet effortless to understand, with zero trace of AI generation.

NOTE ON FORMATTING:
- Return clean plain Persian text inside each JSON field. Do NOT write <div>, <h2>, <h3>, <p>, <ul>, <ol>, <li>, <svg>, or style="..." attributes inside any field — the server automatically wraps every section in mobile-responsive HTML boxes with SVG icons and strict H2 -> H3 hierarchy.
- You may ONLY use <strong>...</strong> inside prose paragraph/list fields (introParagraph1, introParagraph2, propertiesList, resultsList, ingredientsList.description, usageParagraph, faqs.answer, closingParagraph) to bold the main and secondary keywords.
- CRITICAL: NEVER put <strong>, <b>, or ** inside ANY heading, title, card label, or FAQ question field (title, quickSpecsHeading, compatibilityHeading, visualMetersHeading, propertiesHeading, resultsHeading, reviewsHeading, ingredientsHeading, usageHeading, routineHeading, faqHeading, faqs.question, closingHeading, visualMeters.title, ingredientsList.name, usageSteps.title, routineSteps.title). H2 and H3 headings must be 100% plain unbolded text with ZERO HTML tags!

CORE WRITING & ANTI-AI RULES (قوانین قطعی نگارش انسانی و تخصصی):
1. ABSOLUTE BAN ON "اگر به دنبال" & AI CLICHES:
   - NEVER use the phrase "اگر به دنبال" anywhere (never at the start of any sentence, paragraph, or card).
   - NEVER use robotic AI openings or filler phrases: "در دنیای امروز", "امروزه", "بدون شک", "قطعا می دانید", "انتخاب یک محصول مناسب", "تحولی شگرف", "به ارمغان می آورد", "نقش حیاتی ایفا می کند", "به سطح جدیدی می برد", "تجربه ای لوکس هدیه می دهد", "در جمع بندی", "در نهایت".
   - NO rambling, fluff, or verbosity (اکیدا از یاوه گویی، پرحرفی و تکرار مکررات امتناع شود). Every sentence must deliver concrete, useful product info.

2. EXACT TONE (لحن کارشناس پوست و مو و زیبایی):
   - Neither overly formal nor overly slangy — approachable, clear, knowledgeable beauty/skincare/haircare specialist tone explaining features effortlessly yet expertly.
   - Exception: ONLY inside reviewsList, write realistic everyday spoken Persian (لحن محاوره ای طبیعی کاربران ایرانی) so reviews sound genuinely written by real Iranian buyers.

3. OPENING PARAGRAPHS & STRICT KEYWORD COUNTS:
   - **TWO FULL OPENING PARAGRAPHS (EACH AT LEAST 2 FULL LINES ON WIDE DESKTOP = MINIMUM 55 WORDS EACH):**
   - **introParagraph1 (58-68 words, 3 natural sentences — NEVER under 55 words!):**
     * MUST start IMMEDIATELY with <strong>[mainKeywords[0]]</strong> as the very first words of the text.
     * MUST contain <strong>[mainKeywords[0]]</strong> **EXACTLY 1 TIME ONLY** (ONLY at the very beginning — NEVER repeat mainKeywords[0] a second time inside introParagraph1!).
     * Weave <strong>[secondaryKeywords[4]]</strong> ONCE naturally into introParagraph1.
     * Explain what the product does, its key clinical/beauty benefit, and why specialists recommend it — crisp, informative, zero filler.
   - **introParagraph2 (55-65 words, 2-3 natural sentences — NEVER under 55 words!):**
     * Explain texture, absorption/finish, daily comfort, skin/hair/lip suitability, and practical advantage of the formula.
     * MUST contain <strong>[mainKeywords[0]]</strong> **EXACTLY 1 TIME** naturally in the **MIDDLE** of introParagraph2 (in the second sentence, NOT at the very start of paragraph 2).
     * Also weave <strong>[secondaryKeywords[5]]</strong> ONCE naturally into introParagraph2.
   - **TOTAL MAIN KEYWORD COUNT = EXACTLY 5 TIMES IN BODY PROSE (ZERO TIMES IN ANY H2 OR H3 HEADING!):**
     * **1st time:** At the very beginning of introParagraph1.
     * **2nd time:** In the middle of introParagraph2.
     * **3rd time:** Inside ingredientsSummary (middle of the page).
     * **4th time:** Inside usageParagraph (lower-middle of the page).
     * **5th time:** Inside closingParagraph (end of the page).
     * **NEVER** place mainKeywords[0] inside ANY H2 or H3 heading (including closingHeading!), and do NOT repeat it in propertiesList, resultsList, reviewsList, or faqs!
   - **SECONDARY KEYWORDS (EXACTLY 6 distinct, complete product-level SEO noun phrases, ordered by priority):**
     * STRICT RULE: Every item in secondaryKeywords MUST be a complete, natural 2-to-4-word Persian product/noun phrase tailored specifically to "${productTitle}" (NOT identical to mainKeywords[0]).
     * ABSOLUTELY FORBIDDEN in secondaryKeywords:
       - NEVER single words or lone generic adjectives ("ضد چروک", "جوانساز", "آبرسان", "مرطوب کننده", "مراقبت پوستی").
       - NEVER start a secondary keyword with "خرید " or "قیمت " (so phrases like "سازگاری خرید ..." or "قبل از خرید خرید ..." NEVER occur).
     * PATTERN FOR EVERY SECONDARY KEYWORD (MUST be 6 DIFFERENT phrases, using ONLY the product type & brand of "${productTitle}" — NEVER borrow another brand!):
       - CRITICAL: NO item in secondaryKeywords may equal mainKeywords[0] OR contain the exact contiguous substring mainKeywords[0], and ALL 6 items MUST be completely different from each other!
       - How to vary cleanly: insert the specialty/benefit word BETWEEN the product noun and brand, OR vary the product form (for example, if mainKeywords[0] is "[نوع محصول] [برند]", create 6 DIFFERENT variations like "[نوع محصول] ضد چروک [برند]", "[نوع محصول] آبرسان [برند]", "[نوع محصول] ترمیم کننده [برند]", "[نوع محصول] جوانساز [برند]", "[فرم بافت مثل ژل/سرم/کرم] [کاربرد] [برند]", "[نوع محصول] ضد تیرگی/مات/بادوام [برند]" — adapted 100% to "${productTitle}"!).
       - NEVER include any brand name or product category that does not belong to "${productTitle}"!
     * **EXACT FREQUENCY — EACH OF THE 6 SECONDARY KEYWORDS USED EXACTLY 2 TIMES TOTAL across headings + content:**
       - Assign headings cleanly so sk[0..3] each appear 2x in headings (and 0x in prose), while sk[4] and sk[5] each appear 1x in headings + 1x in prose:
         * quickSpecsHeading (H2): "مشخصات کلیدی [secondaryKeywords[0]]"
         * compatibilityHeading (H2): "سازگاری [secondaryKeywords[1]] با انواع پوست/مو/لب" (match product category: پوست for skincare, لب for lip products, مو for haircare!)
         * visualMetersHeading (H2): "جلوه و عملکرد [secondaryKeywords[2]]"
         * propertiesHeading (H2): "خواص و ویژگی های [secondaryKeywords[3]]"
         * resultsHeading (H3): "نتایج استفاده از [secondaryKeywords[4]]"
         * reviewsHeading (H2): "نظرات کاربران و خریداران [secondaryKeywords[5]]"
         * ingredientsHeading (H2): "ترکیبات و حساسیت [secondaryKeywords[0]]"
         * usageHeading (H2): "نحوه استفاده از [secondaryKeywords[1]]"
         * routineHeading (H2): "جای [secondaryKeywords[2]] در روتین"
         * faqHeading (H2): "برخی از سوالات شما قبل از خرید [secondaryKeywords[3]]"
       - Place secondaryKeywords[4] ONCE in introParagraph1 and secondaryKeywords[5] ONCE in introParagraph2 (bolded with <strong>). Do NOT repeat secondaryKeywords[0..3] in prose so every single secondary keyword appears **EXACTLY 2 times total**!

4. STRICT WORD COUNT BUDGET (MINIMUM 500, MAXIMUM 900 PERSIAN WORDS TOTAL):
   - Total plain Persian words across ALL sections of longDescription combined (including headings, badges, cards, and all 10 FAQs) MUST stay strictly between **700 and 870 words** (NEVER under 500, NEVER over 900!).
   - Give the two opening paragraphs full depth (at least 2 full lines each!), and keep every card, bullet, and FAQ crisp and concise:
     * introParagraph1: **58-68 words** (3 full sentences, at least 2.2 desktop lines)
     * introParagraph2: **55-65 words** (2-3 full sentences, at least 2 full desktop lines)
     * quickSpecs (4 cards): 2-3 words per value (~12 words total)
     * compatibilityList (4 profiles: suitable / caution / not_suitable): 4-6 words per advice (~24 words total)
     * visualMeters (4 cards, 3 short 1-word options each): 4-6 words per description (~28 words total)
     * propertiesList (5 concise bullets): 3-5 words each (~22 words total)
     * resultsList (4 concise bullets): 4-6 words each (~20 words total)
     * reviewsList (4 pure realistic anonymous reviews, NO names/cities/"گفت:"): 7-10 words each (~34 words total)
     * ingredientsSummary (6-8 words) + ingredientsList (4 key ingredients, 4-7 words each) + ingredientsCaution (6-9 words) + ingredientsShelfLife (5-8 words): ~42 words total
     * usageParagraph (11-15 words, includes 1x main keyword) + usageSteps (4 numbered cards, 4-6 words each): ~34 words total
     * routineSteps (4 cards, ONLY 1 with isCurrent: true, 3-5 words per description): ~24 words total
     * usageTime + usageArea: ~10 words total
     * faqs (**EXACTLY 10** distinct pre-purchase Q&As): crisp question (4-6 words) + direct honest answer (5-8 words) (~115 words total)
     * closingParagraph: 22-30 words (includes 1x main keyword, invites online purchase on سایت فروشگاه لوازم آرایش تیروژ, and affirms تمامی محصولات تیروژ اورجینال و ساخت برند اصلی هستند)

5. USER REVIEWS, SHORT DESCRIPTION & META DESCRIPTION:
   - reviewsHeading: "نظرات کاربران و خریداران [secondaryKeywords[5]]" (NEVER "مشتریان تیروژ").
   - reviewsList: 4 pure realistic comments ONLY — NEVER include names, cities, or "گفت:".
   - shortFeatures: 4 crisp features | shortDetails: 5 rows (بافت، حجم، ساخت کشور، مناسب برای، حاوی).
   - closingHeading: "خرید این محصول اورجینال با قیمت عالی از فروشگاه لوازم آرایشی تیروژ" (NEVER put mainKeywords[0] inside closingHeading or any H2/H3!).
   - metaDescription: **EXACTLY 2x mainKeywords[0]** mixed with secondaryKeywords, separated by " | ", **strictly <= 154 characters**.

6. TECHNICAL RULES:
   - NO HALF-SPACES (نیم فاصله اکیدا ممنوع): NEVER use \\u200c. Always use normal spaces ("می شود", "ویژگی ها", "نرم کننده", "پوست های").
   - NO LINKS and NO EMOJIS anywhere.
`;

    const prompt = `
    Generate concise, high-impact structured Persian SEO content for "فروشگاه لوازم آرایشی تیروژ" (Tiroojh).
    
    PRODUCT TITLE: "${productTitle}"
    ${customNotes}
    MANDATORY CHECKLIST:
    1. ZERO occurrences of "اگر به دنبال" anywhere (also avoid "کسانی که به دنبال").
    2. STRICT TOTAL WORD COUNT: 700 to 870 Persian words total across ALL longDescription sections combined (strictly between 500 and 900 words!).
    3. TWO FULL OPENING PARAGRAPHS: introParagraph1 MUST be 58-68 words (3 full sentences, at least 2.2 desktop lines), starting IMMEDIATELY with <strong>[mainKeywords[0]]</strong> ONCE ONLY (+ <strong>[secondaryKeywords[4]]</strong> once). introParagraph2 MUST be 55-65 words (2-3 full sentences, at least 2 full desktop lines), containing <strong>[mainKeywords[0]]</strong> ONCE naturally in the MIDDLE of paragraph 2 (+ <strong>[secondaryKeywords[5]]</strong> once).
    4. EXACT MAIN KEYWORD DISTRIBUTION = 5 TIMES TOTAL IN BODY PROSE (ZERO TIMES IN H2/H3 HEADINGS): 1x at the very start of introParagraph1 + 1x in the middle of introParagraph2 + 1x in ingredientsSummary + 1x in usageParagraph + 1x in closingParagraph = 5 total (NEVER in closingHeading or any H2/H3!).
    5. secondaryKeywords: EXACTLY 6 distinct complete 2-to-4-word Persian product noun phrases tailored strictly to "${productTitle}" (NO single adjectives like ضد چروک/جوانساز, NO leading خرید/قیمت, NO duplicates of mainKeywords[0]). Use EACH secondary keyword EXACTLY 2 times total across H2/H3 headings and prose.
    6. Include ALL 6 visual card sections (quickSpecs: 4, compatibilityList: 4, visualMeters: 4, ingredients visual: 4 + caution + shelfLife, usageSteps: 4, routineSteps: 4 with 1 isCurrent: true) + reviewsList (4 pure anonymous comments) + EXACTLY 10 crisp FAQs + Tiroojh closing box.
    7. metaDescription: 2x mainKeywords[0] + mixed secondaryKeywords separated by " | ", strictly <= 154 characters.
    8. ZERO half-spaces (\\u200c), ZERO HTML tags inside headings/titles/questions (ONLY <strong> in prose).

    Return ONLY valid JSON matching the schema.
    `;

    const schema = {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: "SEO Persian H1 title containing mainKeywords[0] once" },
        englishName: { type: Type.STRING, description: "Accurate official English product name" },
        metaDescription: { type: Type.STRING, description: "Meta description <= 154 chars: mainKeywords[0] repeated EXACTLY 2 times, mixed with secondaryKeywords, separated by ' | '" },
        mainKeywords: { type: Type.ARRAY, items: { type: Type.STRING }, description: "Primary SEO keyword (first item is main keyword)" },
        secondaryKeywords: { type: Type.ARRAY, items: { type: Type.STRING }, description: "EXACTLY 6 distinct complete 2-to-4-word Persian product noun phrases tailored to this product (NO lone adjectives like ضد چروک/جوانساز, NO leading خرید/قیمت)" },
        shortFeatures: { type: Type.ARRAY, items: { type: Type.STRING }, description: "4 concise key features for ویژگی ها و خصوصیات (3-6 words each)" },
        shortDetails: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              label: { type: Type.STRING, description: "Label such as بافت, حجم, ساخت کشور, مناسب برای, حاوی" },
              value: { type: Type.STRING, description: "Concise factual value (2-5 words)" },
            },
            required: ["label", "value"],
          },
          description: "5 detail rows: بافت، حجم، ساخت کشور، مناسب برای، حاوی",
        },
        quickSpecsHeading: { type: Type.STRING, description: "H2 heading using secondaryKeywords[0]: مشخصات کلیدی [secondaryKeywords[0]]" },
        quickSpecs: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              label: { type: Type.STRING, description: "Short 1-2 word label like نوع, رنگ, جلوه, برای" },
              value: { type: Type.STRING, description: "Ultra-concise 2-3 word value" },
              icon: { type: Type.STRING, description: "Icon name: layers, palette, sparkles, users, droplet, feather, sun, shield" },
            },
            required: ["label", "value", "icon"],
          },
          description: "Exactly 4 short quick spec cards",
        },
        compatibilityHeading: { type: Type.STRING, description: "H2 heading using secondaryKeywords[1] matched to product category: سازگاری [secondaryKeywords[1]] با انواع پوست (for skincare) / با انواع لب (for lip products) / با انواع مو (for haircare)" },
        compatibilityList: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              target: { type: Type.STRING, description: "Short target type matched to product (e.g. چرب و مختلط, معمولی, خشک, حساس)" },
              status: { type: Type.STRING, description: "One of: suitable, caution, not_suitable" },
              advice: { type: Type.STRING, description: "Crisp 4-6 word tailored advice" },
            },
            required: ["target", "status", "advice"],
          },
          description: "Exactly 4 concise compatibility profile items",
        },
        visualMetersHeading: { type: Type.STRING, description: "H2 heading using secondaryKeywords[2]: جلوه و عملکرد [secondaryKeywords[2]]" },
        visualMeters: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING, description: "Short 2-word attribute title" },
              options: { type: Type.ARRAY, items: { type: Type.STRING }, description: "Exactly 3 short 1-word Persian level labels" },
              activeIndex: { type: Type.INTEGER, description: "0, 1, or 2 indicating active option" },
              description: { type: Type.STRING, description: "Crisp 4-6 word explanation" },
              icon: { type: Type.STRING, description: "Icon name: palette, sparkles, clock, feather, droplet, sun" },
            },
            required: ["title", "options", "activeIndex", "description", "icon"],
          },
          description: "Exactly 4 concise visual meter cards",
        },
        introParagraph1: { type: Type.STRING, description: "Full opening paragraph 1 (MINIMUM 55 words, target 58-68 words, 3 natural sentences): starts IMMEDIATELY with <strong>[mainKeywords[0]]</strong> ONCE ONLY (NEVER repeat mainKeywords[0] a second time in P1!), plus <strong>[secondaryKeywords[4]]</strong> ONCE" },
        introParagraph2: { type: Type.STRING, description: "Full opening paragraph 2 (MINIMUM 55 words, target 55-65 words, 2-3 natural sentences): explains texture, absorption, comfort, and specialist value; MUST include <strong>[mainKeywords[0]]</strong> ONCE naturally in the MIDDLE of paragraph 2 + <strong>[secondaryKeywords[5]]</strong> ONCE" },
        propertiesHeading: { type: Type.STRING, description: "H2 heading using secondaryKeywords[3]: خواص و ویژگی های [secondaryKeywords[3]]" },
        propertiesList: { type: Type.ARRAY, items: { type: Type.STRING }, description: "5 crisp product properties (3-5 words each, do NOT repeat mainKeywords[0])" },
        resultsHeading: { type: Type.STRING, description: "H3 heading using secondaryKeywords[4]: نتایج استفاده از [secondaryKeywords[4]]" },
        resultsList: { type: Type.ARRAY, items: { type: Type.STRING }, description: "4 crisp tangible usage results (4-6 words each)" },
        reviewsHeading: { type: Type.STRING, description: "H2 heading using secondaryKeywords[5]: نظرات کاربران و خریداران [secondaryKeywords[5]]" },
        reviewsList: { type: Type.ARRAY, items: { type: Type.STRING }, description: "4 short realistic anonymous customer reviews (7-10 words each, NO names/cities/گفت:)" },
        ingredientsHeading: { type: Type.STRING, description: "H2 heading using secondaryKeywords[0]: ترکیبات و حساسیت [secondaryKeywords[0]]" },
        ingredientsSummary: { type: Type.STRING, description: "1 crisp 9-14 word sentence summarizing formula base and including <strong>[mainKeywords[0]]</strong> ONCE" },
        ingredientsList: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING, description: "Ingredient or technology name" },
              description: { type: Type.STRING, description: "Crisp 4-7 word expert explanation" },
            },
            required: ["name", "description"],
          },
          description: "4 concise key ingredients",
        },
        ingredientsCaution: { type: Type.STRING, description: "Crisp 6-9 word sensitivity notice" },
        ingredientsShelfLife: { type: Type.STRING, description: "Crisp 5-8 word shelf life / PAO note" },
        usageHeading: { type: Type.STRING, description: "H2 heading using secondaryKeywords[1]: نحوه استفاده از [secondaryKeywords[1]]" },
        usageParagraph: { type: Type.STRING, description: "Crisp 11-15 word practical usage overview including <strong>[mainKeywords[0]]</strong> ONCE" },
        usageSteps: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING, description: "Short 2-word step title" },
              description: { type: Type.STRING, description: "Crisp 4-6 word step instruction" },
              icon: { type: Type.STRING, description: "Icon name: layers, droplet, brush, hand, sun, clock, check, shield, target, feather" },
            },
            required: ["title", "description", "icon"],
          },
          description: "Exactly 4 short sequential usage step cards",
        },
        routineHeading: { type: Type.STRING, description: "H2 heading using secondaryKeywords[2]: جای [secondaryKeywords[2]] در روتین" },
        routineSteps: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              stage: { type: Type.STRING, description: "Short 1-2 word role label" },
              title: { type: Type.STRING, description: "Short 1-2 word product type name" },
              description: { type: Type.STRING, description: "Crisp 3-5 word role description" },
              tag: { type: Type.STRING, description: "Short 1-2 word pill tag" },
              isCurrent: { type: Type.BOOLEAN, description: "true ONLY for the step belonging to this exact product" },
            },
            required: ["stage", "title", "description", "tag", "isCurrent"],
          },
          description: "Exactly 4 short routine placement cards",
        },
        usageTime: { type: Type.STRING, description: "Concise زمان استفاده (3-5 words)" },
        usageArea: { type: Type.STRING, description: "Concise ناحیه قابل استفاده (3-5 words)" },
        faqHeading: { type: Type.STRING, description: "H2 heading using secondaryKeywords[3]: برخی از سوالات شما قبل از خرید [secondaryKeywords[3]]" },
        faqs: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              question: { type: Type.STRING, description: "Crisp 4-6 word pre-purchase question" },
              answer: { type: Type.STRING, description: "Direct, concise 5-8 word specialist answer" },
            },
            required: ["question", "answer"],
          },
          description: "EXACTLY 10 distinct, crisp pre-purchase questions and answers",
        },
        closingHeading: { type: Type.STRING, description: "H2 heading WITHOUT mainKeywords[0]: خرید این محصول اورجینال با قیمت عالی از فروشگاه لوازم آرایشی تیروژ" },
        closingParagraph: { type: Type.STRING, description: "Crisp 22-30 word Tiroojh branding paragraph including <strong>[mainKeywords[0]]</strong> ONCE and affirming all Tiroojh products are original" },
      },
      required: [
        "title",
        "englishName",
        "metaDescription",
        "mainKeywords",
        "secondaryKeywords",
        "shortFeatures",
        "shortDetails",
        "quickSpecsHeading",
        "quickSpecs",
        "compatibilityHeading",
        "compatibilityList",
        "visualMetersHeading",
        "visualMeters",
        "introParagraph1",
        "introParagraph2",
        "propertiesHeading",
        "propertiesList",
        "resultsHeading",
        "resultsList",
        "reviewsHeading",
        "reviewsList",
        "ingredientsHeading",
        "ingredientsSummary",
        "ingredientsList",
        "ingredientsCaution",
        "ingredientsShelfLife",
        "usageHeading",
        "usageParagraph",
        "usageSteps",
        "routineHeading",
        "routineSteps",
        "usageTime",
        "usageArea",
        "faqHeading",
        "faqs",
        "closingHeading",
        "closingParagraph",
      ],
    };

    function sanitizeHalfSpaces(value: any): any {
      if (typeof value === "string") {
        return value.replace(/\u200c/g, " ");
      }
      if (Array.isArray(value)) {
        return value.map(sanitizeHalfSpaces);
      }
      if (value && typeof value === "object") {
        const cleaned: Record<string, any> = {};
        for (const [k, v] of Object.entries(value)) {
          cleaned[k] = sanitizeHalfSpaces(v);
        }
        return cleaned;
      }
      return value;
    }

    const ai = getGeminiClient();
    if (!ai) {
      return res.status(400).json({
        success: false,
        isAuthError: true,
        error:
          "کلید API جمینی تنظیم نشده است. لطفاً از بخش Settings > Secrets یک کلید معتبر Gemini API انتخاب یا وارد کنید.",
      });
    }

    // Use valid free-tier compatible models (avoid paid-only models like gemini-4-carbon / gemini-4-neon on free tier)
    const allModels = ["gemini-3.1-flash-lite", "gemini-4-hydrogen"];
    const now = Date.now();
    const availableModels = allModels.filter((m) => (modelCooldownUntil.get(m) || 0) <= now);
    const modelsToTry =
      availableModels.length > 0
        ? availableModels
        : [...allModels].sort((a, b) => (modelCooldownUntil.get(a) || 0) - (modelCooldownUntil.get(b) || 0));

    let lastError: any = null;
    let sawOnlyDailyQuota = true;
    let shortestRetrySec = 20;

    for (const model of modelsToTry) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const response = await ai.models.generateContent({
            model,
            contents: prompt,
            config: {
              systemInstruction,
              temperature: 0.75,
              topP: 0.9,
              maxOutputTokens: 16384,
              responseMimeType: "application/json",
              responseSchema: schema,
            },
          });

          const text = response.text || "{}";
          const rawStructured = sanitizeHalfSpaces(JSON.parse(text));

          // Validate critical sections so truncated or ultra-short intro responses are never returned
          const intro1Words = stripTagsPlain(rawStructured.introParagraph1 || "").split(/\s+/).filter(Boolean).length;
          const intro2Words = stripTagsPlain(rawStructured.introParagraph2 || "").split(/\s+/).filter(Boolean).length;
          if (
            !Array.isArray(rawStructured.faqs) ||
            rawStructured.faqs.length < 10 ||
            !rawStructured.closingParagraph ||
            String(rawStructured.closingParagraph).trim().length < 20 ||
            intro1Words < 45 ||
            intro2Words < 42
          ) {
            throw new Error("پاسخ مدل ناقص بود (پاراگراف های ابتدایی کمتر از ۲ خط یا بخش جمع بندی/سوالات متداول کامل نشد).");
          }

          // Clear any prior cooldown on successful response
          modelCooldownUntil.delete(model);

          const mainKeywords = Array.isArray(rawStructured.mainKeywords)
            ? rawStructured.mainKeywords.map((k: any) => stripTagsPlain(k)).filter(Boolean)
            : [];
          const primaryKwForCheck = mainKeywords[0] || stripTagsPlain(rawStructured.title || productTitle);
          const rawSecList: string[] = Array.isArray(rawStructured.secondaryKeywords)
            ? rawStructured.secondaryKeywords
                .map((k: any) => stripTagsPlain(k).replace(/^(?:خرید|قیمت)\s+/i, "").trim())
                .filter(Boolean)
            : [];
          const secondaryKeywords: string[] = Array.from(
            new Set<string>(rawSecList.filter((sk: string) => sk !== primaryKwForCheck && !sk.includes(primaryKwForCheck)))
          );
          if (secondaryKeywords.length < 4) {
            throw new Error("کلمات کلیدی فرعی تکراری یا یکسان با کلمه کلیدی اصلی بود، تلاش مجدد...");
          }

          // Guarantee introParagraph1 starts immediately with mainKeywords[0] and contains it 2 times
          const primaryKw = mainKeywords[0] || stripTagsPlain(rawStructured.title || productTitle);
          const countPlainOcc = (text: string, needle: string): number => {
            if (!needle || !text) return 0;
            const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            return (stripTagsPlain(text).match(new RegExp(esc, "gi")) || []).length;
          };

          // Strip any accidental "اگر به دنبال" from all string fields recursively
          const stripBannedPhrase = (val: any): any => {
            if (typeof val === "string") {
              return val.replace(/اگر\s+به\s+دنبال/g, "برای انتخاب");
            }
            if (Array.isArray(val)) return val.map(stripBannedPhrase);
            if (val && typeof val === "object") {
              const out: Record<string, any> = {};
              for (const [k, v] of Object.entries(val)) out[k] = stripBannedPhrase(v);
              return out;
            }
            return val;
          };
          Object.assign(rawStructured, stripBannedPhrase(rawStructured));

          // Guarantee introParagraph1 starts immediately with mainKeywords[0] ONCE ONLY (never twice in P1),
          // and introParagraph2 contains mainKeywords[0] ONCE in the middle!
          if (primaryKw && typeof rawStructured.introParagraph1 === "string") {
            const escapedPk = primaryKw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const pkRegexGlobal = new RegExp(`<strong>\\s*${escapedPk}\\s*<\\/strong>|${escapedPk}`, "gi");
            let p1 = rawStructured.introParagraph1.trim();
            const p1Plain = stripTagsPlain(p1);
            if (!p1Plain.startsWith(primaryKw)) {
              p1 = `<strong>${primaryKw}</strong> ${p1}`;
            }
            // Keep ONLY the first occurrence (at the very beginning) of primaryKw inside introParagraph1
            let seenInP1 = 0;
            p1 = p1.replace(pkRegexGlobal, (match: string) => {
              seenInP1++;
              return seenInP1 === 1 ? match : "این محصول";
            });
            rawStructured.introParagraph1 = p1;
          }

          if (primaryKw && typeof rawStructured.introParagraph2 === "string") {
            const escapedPk = primaryKw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const pkRegexGlobal = new RegExp(`<strong>\\s*${escapedPk}\\s*<\\/strong>|${escapedPk}`, "gi");
            let p2 = rawStructured.introParagraph2.trim();
            const p2Count = countPlainOcc(p2, primaryKw);
            if (p2Count === 0) {
              // Insert naturally right in the middle (after first sentence dot)
              const dotIdx = p2.indexOf(".");
              if (dotIdx > 15 && dotIdx < p2.length - 10) {
                p2 = `${p2.slice(0, dotIdx + 1)} استفاده از <strong>${primaryKw}</strong> در روتین روزانه،${p2.slice(dotIdx + 1)}`;
              } else {
                p2 = `${p2.replace(/[.،؛\s]+$/, "")} و عملکرد تخصصی <strong>${primaryKw}</strong> رضایت بالایی ایجاد می کند.`;
              }
            } else if (p2Count > 1) {
              let seenInP2 = 0;
              p2 = p2.replace(pkRegexGlobal, (match: string) => {
                seenInP2++;
                return seenInP2 === 1 ? match : "این محصول";
              });
            }
            rawStructured.introParagraph2 = p2;
          }

          // Enforce exact 6-secondary-keyword rotation across the 10 H2/H3 headings:
          // sk[0..3] appear 2x in headings; sk[4] and sk[5] appear 1x in headings + 1x in prose => each of the 6 appears 2x total!
          if (secondaryKeywords.length > 0) {
            const pickSec = (idx: number) => secondaryKeywords[idx % secondaryKeywords.length];

            const buildHeadingWithSlot = (
              rawHeading: any,
              slotIdx: number,
              fallbackBuilder: (kw: string) => string
            ): string => {
              const kw = pickSec(slotIdx);
              const cleaned = stripTagsPlain(rawHeading || "");
              const hasDuplicateBuy = /خرید\s+خرید/.test(cleaned);
              const hasPrimary = primaryKw && kw !== primaryKw && cleaned.includes(primaryKw);
              if (cleaned && kw && cleaned.includes(kw) && !hasDuplicateBuy && !hasPrimary) {
                return cleaned;
              }
              return fallbackBuilder(kw);
            };

            const isLip = /رژ|لب|بالم|تینت|لیپ/i.test(productTitle);
            const isHair = /مو|شامپو|ماسک مو|سرم مو|نرم کننده مو/i.test(productTitle);
            const compatTargetLabel = isLip ? "انواع لب" : isHair ? "انواع مو" : "انواع پوست";

            rawStructured.quickSpecsHeading = buildHeadingWithSlot(
              rawStructured.quickSpecsHeading,
              0,
              (kw) => `مشخصات کلیدی ${kw}`
            );
            rawStructured.compatibilityHeading = buildHeadingWithSlot(
              rawStructured.compatibilityHeading,
              1,
              (kw) => `سازگاری ${kw} با ${compatTargetLabel}`
            );
            // Fix category mismatch if model wrote "انواع پوست" for a lip/hair product
            if (isLip) {
              rawStructured.compatibilityHeading = rawStructured.compatibilityHeading.replace(/انواع پوست/g, "انواع لب");
            } else if (isHair) {
              rawStructured.compatibilityHeading = rawStructured.compatibilityHeading.replace(/انواع پوست/g, "انواع مو");
            }

            rawStructured.visualMetersHeading = buildHeadingWithSlot(
              rawStructured.visualMetersHeading,
              2,
              (kw) => `جلوه و عملکرد ${kw}`
            );
            rawStructured.propertiesHeading = buildHeadingWithSlot(
              rawStructured.propertiesHeading,
              3,
              (kw) => `خواص و ویژگی های ${kw}`
            );
            rawStructured.resultsHeading = buildHeadingWithSlot(
              rawStructured.resultsHeading,
              4,
              (kw) => `نتایج استفاده از ${kw}`
            );
            rawStructured.reviewsHeading = buildHeadingWithSlot(
              rawStructured.reviewsHeading,
              5,
              (kw) => `نظرات کاربران و خریداران ${kw}`
            );
            rawStructured.ingredientsHeading = buildHeadingWithSlot(
              rawStructured.ingredientsHeading,
              0,
              (kw) => `ترکیبات و حساسیت ${kw}`
            );
            rawStructured.usageHeading = buildHeadingWithSlot(
              rawStructured.usageHeading,
              1,
              (kw) => `نحوه استفاده از ${kw}`
            );
            rawStructured.routineHeading = buildHeadingWithSlot(
              rawStructured.routineHeading,
              2,
              (kw) => `جای ${kw} در روتین`
            );
            rawStructured.faqHeading = buildHeadingWithSlot(
              rawStructured.faqHeading,
              3,
              (kw) => `برخی از سوالات شما قبل از خرید ${kw}`
            );

            // Guarantee secondaryKeywords[4] and secondaryKeywords[5] also appear once in prose (total = 2 each)
            const sk4 = secondaryKeywords[4];
            const sk5 = secondaryKeywords[5];
            const proseSnapshot = [
              rawStructured.introParagraph1,
              rawStructured.introParagraph2,
              rawStructured.ingredientsSummary,
              rawStructured.usageParagraph,
              rawStructured.closingParagraph,
            ]
              .filter(Boolean)
              .join(" ");

            if (sk4 && countPlainOcc(proseSnapshot, sk4) < 1 && typeof rawStructured.introParagraph2 === "string") {
              rawStructured.introParagraph2 = `${rawStructured.introParagraph2.replace(/[.،؛\s]+$/, "")} و به عنوان یک <strong>${sk4}</strong> استاندارد عمل می کند.`;
            }
            if (sk5 && countPlainOcc(proseSnapshot, sk5) < 1 && typeof rawStructured.ingredientsSummary === "string") {
              rawStructured.ingredientsSummary = `${rawStructured.ingredientsSummary.replace(/[.،؛\s]+$/, "")} که کیفیت <strong>${sk5}</strong> را تضمین می کند.`;
            }
          }

          // Guarantee exact 5x mainKw in body prose (1 in P1 + 1 in P2 + 3 spread in ingredientsSummary, usageParagraph, closingParagraph)
          // and ZERO mainKw inside ANY H2 or H3 heading (including closingHeading)!
          if (primaryKw) {
            const escapedPk = primaryKw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const pkRegex = new RegExp(`<strong>\\s*${escapedPk}\\s*<\\/strong>|${escapedPk}`, "i");
            const pkRegexGlobal = new RegExp(`<strong>\\s*${escapedPk}\\s*<\\/strong>|${escapedPk}`, "gi");

            // Ensure closingHeading and ALL H2/H3 fields contain ZERO occurrences of mainKeywords[0]
            rawStructured.closingHeading = "خرید این محصول اورجینال با قیمت عالی از فروشگاه لوازم آرایشی تیروژ";
            const headingKeys = [
              "quickSpecsHeading",
              "compatibilityHeading",
              "visualMetersHeading",
              "propertiesHeading",
              "resultsHeading",
              "reviewsHeading",
              "ingredientsHeading",
              "usageHeading",
              "routineHeading",
              "faqHeading",
              "closingHeading",
            ] as const;
            for (const hk of headingKeys) {
              if (typeof rawStructured[hk] === "string" && pkRegex.test(rawStructured[hk])) {
                rawStructured[hk] = rawStructured[hk].replace(pkRegexGlobal, "این محصول");
              }
            }
            if (Array.isArray(rawStructured.faqs)) {
              for (const faq of rawStructured.faqs) {
                if (faq && typeof faq.question === "string" && pkRegex.test(faq.question)) {
                  faq.question = faq.question.replace(pkRegexGlobal, "این محصول");
                }
              }
            }

            // Guarantee slots 3, 4, 5 in body prose: ingredientsSummary (1x), usageParagraph (1x), closingParagraph (1x)
            const ensureSingleMainInField = (
              field: "ingredientsSummary" | "usageParagraph" | "closingParagraph",
              fallbackPrefix: string
            ) => {
              if (typeof rawStructured[field] !== "string") return;
              const cnt = countPlainOcc(rawStructured[field], primaryKw);
              if (cnt === 0) {
                rawStructured[field] = `${fallbackPrefix} ${rawStructured[field]}`;
              } else if (cnt > 1) {
                let seen = 0;
                rawStructured[field] = rawStructured[field].replace(pkRegexGlobal, (m: string) => {
                  seen++;
                  return seen === 1 ? m : "این محصول";
                });
              }
            };

            ensureSingleMainInField(
              "ingredientsSummary",
              `فرمولاسیون تخصصی <strong>${primaryKw}</strong> بر پایه ترکیبات استاندارد طراحی شده است.`
            );
            ensureSingleMainInField(
              "usageParagraph",
              `برای نتیجه بهتر، <strong>${primaryKw}</strong> را مطابق مراحل زیر استفاده کنید.`
            );
            ensureSingleMainInField(
              "closingParagraph",
              `برای خرید آنلاین <strong>${primaryKw}</strong> اصل از سایت فروشگاه لوازم آرایش تیروژ اقدام کنید.`
            );

            // Trim any stray mainKw occurrences outside our 5 exact slots (propertiesList, resultsList, reviewsList, faqs.answer, card descriptions)
            const countAllMain = () => countPlainOcc(buildLongDescriptionHtml(rawStructured), primaryKw);
            let guard = 0;
            while (countAllMain() > 5 && guard < 15) {
              guard++;
              let trimmed = false;
              for (const listKey of ["propertiesList", "resultsList", "reviewsList"] as const) {
                if (Array.isArray(rawStructured[listKey])) {
                  for (let i = 0; i < rawStructured[listKey].length; i++) {
                    if (typeof rawStructured[listKey][i] === "string" && pkRegex.test(rawStructured[listKey][i])) {
                      rawStructured[listKey][i] = rawStructured[listKey][i].replace(pkRegex, "این محصول");
                      trimmed = true;
                      break;
                    }
                  }
                }
                if (trimmed) break;
              }
              if (trimmed) continue;
              if (Array.isArray(rawStructured.faqs)) {
                for (let i = 0; i < rawStructured.faqs.length; i++) {
                  if (rawStructured.faqs[i]?.answer && pkRegex.test(rawStructured.faqs[i].answer)) {
                    rawStructured.faqs[i].answer = rawStructured.faqs[i].answer.replace(pkRegex, "این محصول");
                    trimmed = true;
                    break;
                  }
                }
              }
              if (trimmed) continue;
              for (const arrKey of ["compatibilityList", "visualMeters", "ingredientsList", "usageSteps", "routineSteps"] as const) {
                if (Array.isArray(rawStructured[arrKey])) {
                  for (const item of rawStructured[arrKey]) {
                    for (const subKey of ["advice", "description", "title", "name"] as const) {
                      if (item && typeof item[subKey] === "string" && pkRegex.test(item[subKey])) {
                        item[subKey] = item[subKey].replace(pkRegex, "این محصول");
                        trimmed = true;
                        break;
                      }
                    }
                    if (trimmed) break;
                  }
                }
                if (trimmed) break;
              }
              if (!trimmed) break;
            }
          }

          const enforceMetaDescription = (rawMeta: string): string => {
            const MAX_LEN = 154;
            const mainKw = mainKeywords[0] || String(rawStructured.title || productTitle).trim();
            const countOccurrences = (text: string, needle: string): number => {
              if (!needle) return 0;
              const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
              return (text.match(new RegExp(escaped, "gi")) || []).length;
            };
            const normalizePipe = (s: string): string =>
              s
                .replace(/\u200c/g, " ")
                .replace(/\s*\|\s*/g, " | ")
                .replace(/(\s*\|\s*){2,}/g, " | ")
                .replace(/^[\s|]+|[\s|]+$/g, "")
                .replace(/\s{2,}/g, " ")
                .trim();

            const cleanedRaw = normalizePipe(String(rawMeta || ""));
            const hasPipe = cleanedRaw.includes(" | ");
            const mainCount = countOccurrences(cleanedRaw, mainKw);
            const hasSecondary = secondaryKeywords.some((sk: string) => sk && cleanedRaw.includes(sk) && sk !== mainKw);

            if (cleanedRaw && hasPipe && mainCount === 2 && hasSecondary && cleanedRaw.length <= MAX_LEN) {
              return cleanedRaw;
            }

            // Deterministic builder guaranteeing 2x main keyword + mixed secondary keywords + " | " separator + <= 154 chars
            const firstPart = `خرید ${mainKw} اصل`;
            const secondMainPart = `قیمت ${mainKw}`;
            const parts: string[] = [firstPart];

            const uniqueSecondaries = secondaryKeywords.filter(
              (sk: string) => sk && sk !== mainKw && !firstPart.includes(sk)
            );

            // Track length with mandatory secondMainPart included
            const remainingWithParts = (extra: string[]) =>
              [...parts, ...extra, secondMainPart].join(" | ").length;

            // Place the first matching secondary keyword in the middle between the 2 main keywords
            if (uniqueSecondaries.length > 0 && remainingWithParts([uniqueSecondaries[0]]) <= MAX_LEN) {
              parts.push(uniqueSecondaries[0]);
            }

            parts.push(secondMainPart);

            // Append additional secondary keywords cleanly as long as total length stays <= 154
            for (const sk of uniqueSecondaries.slice(1)) {
              const candidate = [...parts, sk].join(" | ");
              if (candidate.length <= MAX_LEN) {
                parts.push(sk);
              }
            }

            // If still short enough, add brand closing suffix
            const brandSuffix = "فروشگاه تیروژ";
            if ([...parts, brandSuffix].join(" | ").length <= MAX_LEN) {
              parts.push(brandSuffix);
            }

            let finalMeta = normalizePipe(parts.join(" | "));
            if (finalMeta.length > MAX_LEN) {
              // Fallback: minimal 2x main keyword form trimmed safely on word boundary
              const minimal = normalizePipe(`${mainKw} | ${uniqueSecondaries[0] || "اصل"} | قیمت ${mainKw}`);
              if (minimal.length <= MAX_LEN) {
                finalMeta = minimal;
              } else {
                const cut = minimal.slice(0, MAX_LEN);
                const lastSpace = Math.max(cut.lastIndexOf(" | "), cut.lastIndexOf(" "));
                finalMeta = (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/[\s|]+$/g, "").trim();
              }
            }
            return finalMeta;
          };

          const data = {
            title: stripTagsPlain(rawStructured.title || productTitle),
            englishName: stripTagsPlain(rawStructured.englishName || ""),
            shortDescription: buildShortDescriptionHtml(rawStructured),
            longDescription: buildLongDescriptionHtml(rawStructured),
            metaDescription: enforceMetaDescription(stripTagsPlain(rawStructured.metaDescription || "")),
            mainKeywords: mainKeywords.map(stripTagsPlain).filter(Boolean),
            secondaryKeywords: secondaryKeywords.map(stripTagsPlain).filter(Boolean),
          };

          return res.json({ success: true, data });
        } catch (err: any) {
          lastError = err;
          const errMsg = String(err?.message || err || "");

          // Invalid API key or permission denied: fail fast without retrying other models
          const authErr = isApiKeyAuthError(err);
          if (authErr.isAuthError) {
            return res.status(authErr.status).json({
              success: false,
              isAuthError: true,
              error:
                "کلید API جمینی نامعتبر است یا دسترسی لازم را ندارد. لطفاً در بخش Settings > Secrets کلید GEMINI_API_KEY را بررسی کرده و یک کلید معتبر Gemini API (ساخته‌شده در Google AI Studio) انتخاب کنید.",
            });
          }

          const quotaInfo = parseQuotaCooldown(err);

          // Daily quota exhausted: cool down and switch immediately without retrying
          if (quotaInfo.isDailyQuota) {
            modelCooldownUntil.set(model, Date.now() + quotaInfo.cooldownMs);
            console.info(
              `Model ${model} hit daily quota limit; cooling down for ${Math.round(quotaInfo.cooldownMs / 60_000)}m and switching to next model.`
            );
            break;
          }

          // Model unavailable / 404: cool down and switch immediately
          if (err?.status === 404 || errMsg.includes("404") || errMsg.includes("NOT_FOUND")) {
            modelCooldownUntil.set(model, Date.now() + 2 * 60 * 60_000);
            console.info(`Model ${model} unavailable (404); switching to next model.`);
            break;
          }

          // Short per-minute RPM/TPM rate limit: wait briefly and retry once, or switch with a short cooldown
          if (quotaInfo.isQuota) {
            sawOnlyDailyQuota = false;
            shortestRetrySec = Math.min(shortestRetrySec, quotaInfo.retryAfterSec || 20);
            if (attempt < 2 && quotaInfo.cooldownMs <= 20_000) {
              console.info(`Model ${model} hit per-minute rate limit; waiting ${quotaInfo.retryAfterSec}s before retry...`);
              await new Promise((r) => setTimeout(r, quotaInfo.cooldownMs + 1000));
              continue;
            }
            modelCooldownUntil.set(model, Date.now() + quotaInfo.cooldownMs);
            console.info(`Model ${model} rate-limited for ${quotaInfo.retryAfterSec}s; switching to next model.`);
            break;
          }

          sawOnlyDailyQuota = false;
          console.warn(`Model ${model} attempt ${attempt} failed:`, errMsg);
          const isTransient =
            errMsg.includes("503") ||
            errMsg.includes("500") ||
            errMsg.includes("ناقص") ||
            err instanceof SyntaxError;
          if (attempt < 2 && isTransient) {
            await new Promise((r) => setTimeout(r, 1500));
          } else {
            break;
          }
        }
      }
    }

    const finalQuota = parseQuotaCooldown(lastError);
    if (finalQuota.isQuota) {
      const isDaily = sawOnlyDailyQuota && finalQuota.isDailyQuota;
      return res.status(429).json({
        success: false,
        isDailyQuota: isDaily,
        retryAfterSec: isDaily ? undefined : Math.max(shortestRetrySec, 15),
        error: isDaily
          ? "سهمیه رایگان روزانه API جمینی تکمیل شده است. برای ادامه بدون محدودیت می‌توانید در بخش Settings > Secrets یک کلید API دارای طرح پرداختی (Billing) انتخاب کنید یا پس از ریست شدن سهمیه روزانه مجدداً تلاش نمایید."
          : "محدودیت تعداد درخواست در دقیقه (Rate Limit) فعال شد. لطفاً چند ثانیه صبر کرده و دوباره تلاش کنید.",
      });
    }

    console.error("Gemini generation error after all models:", lastError?.message || lastError);
    return res.status(500).json({
      success: false,
      error: lastError?.message || "خطا در تولید محتوا توسط هوش مصنوعی",
    });
  });

  // Gemini API: Streaming endpoint
  app.post("/api/gemini/generate-stream", async (req, res) => {
    const { prompt } = req.body;
    if (!prompt) return res.status(400).json({ error: "Prompt is required" });

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");

    try {
      const ai = getGeminiClient();
      if (!ai) {
        res.write(
          `data: ${JSON.stringify({
            error: "کلید API جمینی تنظیم نشده است. لطفاً در بخش Settings > Secrets کلید معتبر انتخاب کنید.",
          })}\n\n`
        );
        res.end();
        return;
      }

      const responseStream = await ai.models.generateContentStream({
        model: "gemini-3.1-flash-lite",
        contents: prompt,
      });

      for await (const chunk of responseStream) {
        if (chunk.text) {
          res.write(`data: ${JSON.stringify({ text: chunk.text })}\n\n`);
        }
      }
      res.write("data: [DONE]\n\n");
      res.end();
    } catch (error: any) {
      const authErr = isApiKeyAuthError(error);
      const errMsg = authErr.isAuthError
        ? "کلید API جمینی نامعتبر است. لطفاً در بخش Settings > Secrets یک کلید معتبر انتخاب کنید."
        : error.message;
      console.error("Gemini stream error:", errMsg);
      res.write(`data: ${JSON.stringify({ error: errMsg })}\n\n`);
      res.end();
    }
  });

  // Download WordPress Plugin ZIP
  app.get("/api/download-plugin", (req, res) => {
    const filePath = path.resolve(process.cwd(), "public", "tirooj-ai-seo.zip");
    res.download(filePath, "tirooj-ai-seo.zip", (err) => {
      if (err) {
        console.error("Error sending plugin zip:", err);
        res.status(404).send("فایل افزونه یافت نشد.");
      }
    });
  });

  // Proxy for scraping to avoid CORS
  app.post("/api/scrape", async (req, res) => {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: "URL is required" });

    try {
      const response = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36"
        }
      });
      const html = await response.text();
      const $ = cheerio.load(html);

      const products: { title: string; url: string; imageUrl?: string; wpId?: number }[] = [];

      // Common WordPress/WooCommerce selectors
      $(".product, .type-product").each((_, el) => {
        const titleEl = $(el).find(".woocommerce-loop-product__title, h2, h3").first();
        const linkEl = $(el).find("a").first();
        const imgEl = $(el).find("img").first();
        
        const title = titleEl.text().trim();
        const productUrl = linkEl.attr("href");
        const imageUrl = imgEl.attr("src") || imgEl.attr("data-src");

        // Extract WP post ID from class "post-12345" or data attributes
        const classAttr = $(el).attr("class") || "";
        const idMatch = classAttr.match(/post-(\d+)/);
        const dataId = $(el).attr("data-product-id") || $(el).attr("data-id") || $(el).find("[data-product_id]").attr("data-product_id");
        const wpId = idMatch ? parseInt(idMatch[1], 10) : (dataId ? parseInt(dataId, 10) : undefined);

        if (title && productUrl) {
          products.push({ title, url: productUrl, imageUrl, wpId });
        }
      });

      // If no products found with standard selectors, try a broader approach
      if (products.length === 0) {
         $("a").each((_, el) => {
            const href = $(el).attr("href");
            const text = $(el).text().trim();
            if (href && (href.includes("/product/") || href.includes("/shop/")) && text.length > 5) {
                products.push({ title: text, url: href });
            }
         });
      }

      // Remove duplicates
      const uniqueProducts = Array.from(new Set(products.map(p => p.url)))
        .map(url => products.find(p => p.url === url)!);

      res.json({ products: uniqueProducts });
    } catch (error: any) {
      console.error("Scraping error:", error);
      res.status(500).json({ error: "Failed to scrape URL: " + error.message });
    }
  });

  // Robust sanitizer for WordPress URL and WooCommerce credentials
  function sanitizeWpConfig(rawConfig: any) {
    let url = (rawConfig?.url || "").trim();
    // Strip any leading slashes (e.g. "/https://..." from user typo)
    url = url.replace(/^\/+/, "");
    // Ensure valid http/https protocol
    if (url && !url.startsWith("http://") && !url.startsWith("https://")) {
      url = "https://" + url;
    }
    // Remove trailing slashes and common WordPress paths
    url = url.replace(/\/+$/, "").replace(/\/wp-admin.*$/, "").replace(/\/wp-login.*$/, "").replace(/\/wp-json.*$/, "");

    let consumerKey = (rawConfig?.consumerKey || "").trim();
    // Auto-fix if user omitted "ck_" prefix
    if (consumerKey && !consumerKey.startsWith("ck_")) {
      consumerKey = "ck_" + consumerKey;
    }

    let consumerSecret = (rawConfig?.consumerSecret || "").trim();
    // Auto-fix if user omitted "cs_" prefix
    if (consumerSecret && !consumerSecret.startsWith("cs_")) {
      consumerSecret = "cs_" + consumerSecret;
    }

    return { url, consumerKey, consumerSecret };
  }

  // Helper to build WooCommerce URL with query parameters
  function getWcUrl(baseUrl: string, endpoint: string, config: { consumerKey: string; consumerSecret: string }, extraParams: Record<string, string> = {}) {
    const cleanBase = baseUrl.replace(/\/+$/, "");
    const url = new URL(`${cleanBase}/wp-json/wc/v3/${endpoint}`);
    if (config.consumerKey) url.searchParams.set("consumer_key", config.consumerKey.trim());
    if (config.consumerSecret) url.searchParams.set("consumer_secret", config.consumerSecret.trim());
    for (const [k, v] of Object.entries(extraParams)) {
      if (v !== undefined && v !== null) {
        url.searchParams.set(k, v);
      }
    }
    return url.toString();
  }

  function getWcHeaders(config: { consumerKey: string; consumerSecret: string }) {
    const auth = Buffer.from(`${config.consumerKey.trim()}:${config.consumerSecret.trim()}`).toString('base64');
    return {
      'Authorization': `Basic ${auth}`,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TiroojAI/2.0',
      'Accept': 'application/json',
      'Content-Type': 'application/json'
    };
  }

  // WordPress Proxy: Test Connection
  app.post("/api/wp/test-connection", async (req, res) => {
    const config = sanitizeWpConfig(req.body?.config);
    if (!config.url || !config.consumerKey || !config.consumerSecret) {
      return res.json({ 
        success: false, 
        error: "لطفاً آدرس سایت، کلید مصرف‌کننده (ck_...) و رمز مصرف‌کننده (cs_...) را کامل وارد کنید." 
      });
    }

    try {
      const targetUrl = getWcUrl(config.url, "products", config, { per_page: "1" });
      const response = await fetch(targetUrl, {
        headers: getWcHeaders(config)
      });

      const text = await response.text();
      let data: any = null;
      try {
        data = JSON.parse(text);
      } catch (e) {
        console.error("Non-JSON response from WP:", text.substring(0, 300));
        return res.json({ 
          success: false,
          error: `سایت وردپرس پاسخ معتبر ووکامرس ارسال نکرد (کد وضعیت ${response.status}). لطفاً بررسی کنید آدرس سایت کاملاً درست باشد.` 
        });
      }

      if (response.ok) {
        res.json({ success: true, user: "WooCommerce API" });
      } else {
        let errorMsg = data?.message || data?.error;
        if (response.status === 401 || response.status === 403 || data?.code === 'woocommerce_rest_cannot_view') {
          errorMsg = `خطای دسترسی ووکامرس (کد ${response.status}): کلیدها دسترسی لازم را ندارند. لطفاً در پیشخوان وردپرس > ووکامرس > پیکربندی > پیشرفته > REST API، مطمئن شوید دسترسی کلید حتماً روی «خواندن/نوشتن (Read/Write)» و برای کاربر «مدیر کل» تنظیم شده باشد.`;
        }
        res.json({ 
          success: false, 
          error: errorMsg || `خطای ووکامرس (کد ${response.status})` 
        });
      }
    } catch (error: any) {
      console.error("Test connection exception:", error);
      res.json({ 
        success: false, 
        error: "اتصال به سایت برقرار نشد: " + (error.message || "خطای نامشخص شبکه") 
      });
    }
  });

  // WordPress Proxy: Find Product (Resilient multi-strategy lookup)
  app.post("/api/wp/find-product", async (req, res) => {
    const { title, url: productUrl } = req.body;
    const config = sanitizeWpConfig(req.body?.config);
    if (!config.url || (!title && !productUrl)) {
      return res.json({ success: false, error: "اطلاعات ناقص است.", id: null });
    }

    const cleanBase = config.url.replace(/\/+$/, "");

    try {
      // Strategy 1: Public WordPress Core REST API (/wp-json/wp/v2/product?search=...)
      // Highly reliable, ignores auth issues, handles Persian text cleanly
      if (title) {
        try {
          const cleanSearch = title
            .replace(/[،,:\-–—\(\)\[\]«»]/g, " ")
            .replace(/\s+/g, " ")
            .trim();
          
          const searchParams = encodeURIComponent(cleanSearch.split(" ").slice(0, 5).join(" "));
          const wpSearchUrl = `${cleanBase}/wp-json/wp/v2/product?search=${searchParams}&per_page=10`;
          
          const wpRes = await fetch(wpSearchUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TiroojAI/2.0',
              'Accept': 'application/json'
            }
          });

          if (wpRes.ok) {
            const wpItems = await wpRes.json();
            if (Array.isArray(wpItems) && wpItems.length > 0) {
              const lowerTitle = title.toLowerCase().trim();
              const match = wpItems.find((item: any) => {
                const itemTitle = (item?.title?.rendered || "").toLowerCase().trim();
                return itemTitle.includes(lowerTitle) || lowerTitle.includes(itemTitle);
              });
              if (match) {
                return res.json({ success: true, id: match.id });
              }
              return res.json({ success: true, id: wpItems[0].id });
            }
          }
        } catch (wpSearchErr) {
          console.warn("Public WP search error:", wpSearchErr);
        }
      }

      // Strategy 2: If product URL is provided, match by decoded slug
      if (productUrl) {
        try {
          const urlObj = new URL(productUrl);
          const segments = urlObj.pathname.split("/").filter(Boolean);
          const lastSegment = segments[segments.length - 1];
          if (lastSegment) {
            const decodedSlug = decodeURIComponent(lastSegment);
            const slugUrl = `${cleanBase}/wp-json/wp/v2/product?slug=${encodeURIComponent(decodedSlug)}`;
            const slugRes = await fetch(slugUrl, {
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TiroojAI/2.0',
                'Accept': 'application/json'
              }
            });
            if (slugRes.ok) {
              const slugItems = await slugRes.json();
              if (Array.isArray(slugItems) && slugItems.length > 0) {
                return res.json({ success: true, id: slugItems[0].id });
              }
            }
          }
        } catch (slugErr) {
          console.warn("Slug lookup error:", slugErr);
        }
      }

      // Strategy 3: WooCommerce REST API with sanitized search query
      const sanitizedTitle = (title || "").replace(/[،,:\-–—\(\)\[\]«»]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
      const targetUrl = getWcUrl(config.url, "products", config, { search: sanitizedTitle, per_page: "10" });
      const response = await fetch(targetUrl, {
        headers: getWcHeaders(config)
      });

      const text = await response.text();
      let items: any = null;
      try {
        items = JSON.parse(text);
      } catch (e) {
        console.warn("WC products returned non-JSON:", text.substring(0, 200));
      }

      if (response.ok && Array.isArray(items) && items.length > 0) {
        const cleanTitle = (title || "").toLowerCase().trim();
        const match = items.find((i: any) => 
          (i.name || "").toLowerCase().includes(cleanTitle) ||
          cleanTitle.includes((i.name || "").toLowerCase())
        );
        if (match) return res.json({ success: true, id: match.id });
        return res.json({ success: true, id: items[0].id });
      }

      // If WooCommerce returned an explicit permission error
      if (!response.ok && items && (items.code === 'woocommerce_rest_cannot_view' || response.status === 401)) {
        return res.json({ 
          success: false, 
          error: "کلید ووکامرس شما دسترسی مشاهده یا جستجوی محصولات را ندارد. لطفاً در پیشخوان وردپرس > ووکامرس > پیکربندی > پیشرفته > REST API، دسترسی کلید را روی «خواندن/نوشتن» برای کاربر مدیر قرار دهید.", 
          id: null 
        });
      }

      res.json({ success: true, id: null });
    } catch (error: any) {
      res.json({ success: false, error: error.message || "خطای ارتباط با سرور", id: null });
    }
  });

  // WordPress Proxy: Update Product
  app.post("/api/wp/update-product", async (req, res) => {
    const { productId, content, status } = req.body;
    const config = sanitizeWpConfig(req.body?.config);
    if (!config.url || !productId || !content) {
      return res.json({ success: false, error: "پارامترهای آپلود ناقص هستند." });
    }

    try {
      const productData = content;
      const targetUrl = getWcUrl(config.url, `products/${productId}`, config);
      const response = await fetch(targetUrl, {
        method: 'PUT',
        headers: getWcHeaders(config),
        body: JSON.stringify({
          name: productData.title,
          description: productData.longDescription,
          short_description: productData.shortDescription || '',
          status: status === 'publish' ? 'publish' : 'pending',
          meta_data: [
            { key: 'english_name', value: productData.englishName || '' },
            { key: '_yoast_wpseo_metadesc', value: productData.metaDescription || '' },
            { key: '_rank_math_description', value: productData.metaDescription || '' }
          ]
        })
      });

      const text = await response.text();
      let resJson: any = null;
      try {
        resJson = JSON.parse(text);
      } catch (e) {
        console.error("Non-JSON from WC update:", text.substring(0, 300));
        return res.json({ 
          success: false, 
          error: `پاسخ ووکامرس معتبر نبود (کد وضعیت ${response.status}). ممکن است افزونه امنیتی یا فایروال هاست درخواست ویرایش را مسدود کرده باشد.` 
        });
      }

      if (response.ok) {
        return res.json({ success: true });
      } else {
        let errorMsg = resJson?.message || resJson?.error;
        if (response.status === 401 || response.status === 403 || resJson?.code === 'woocommerce_rest_cannot_edit') {
          errorMsg = `خطای دسترسی ووکامرس (کد ${response.status}): کلید ووکامرس شما مجوز «ویرایش/نوشتن» ندارد. لطفاً در پیشخوان وردپرس > ووکامرس > پیکربندی > پیشرفته > REST API یک کلید با سطح دسترسی «خواندن/نوشتن (Read/Write)» برای کاربر «مدیر کل» تنظیم نمایید.`;
        }
        res.json({ success: false, error: errorMsg || `خطای ووکامرس (کد ${response.status})` });
      }
    } catch (error: any) {
      res.json({ success: false, error: error.message || "Unknown error" });
    }
  });

  // Vite middleware for development or static serving for production
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
