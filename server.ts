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
      "border: 1.5px solid #dc143c; border-radius: 14px; padding: 10px 8px; margin: 12px 0; background-color: #ffffff; letter-spacing: -1.5px;";
    const H2_STYLE =
      "color: #dc143c; margin-top: 0; margin-bottom: 14px; font-size: 18px; border-bottom: 1px solid #f5c2cc; padding-bottom: 8px;";
    const H2_CLOSING_STYLE =
      "color: #dc143c; margin-top: 0; margin-bottom: 12px; font-size: 18px; border-bottom: 2px solid #dc143c; padding-bottom: 8px;";
    const SUBTITLE_STYLE =
      "color: #dc143c; font-weight: bold; font-size: 16px; margin-top: 0; margin-bottom: 10px; border-bottom: 1px solid #f5c2cc; padding-bottom: 6px;";

    const escapeHtml = (text: string): string =>
      String(text || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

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

    const buildShortDescriptionHtml = (d: any): string => {
      const features = (Array.isArray(d.shortFeatures) ? d.shortFeatures : [])
        .map((item: string) => sanitizeInlineStrong(item))
        .filter(Boolean);
      const details = (Array.isArray(d.shortDetails) ? d.shortDetails : [])
        .filter((item: any) => item && item.label && item.value)
        .map(
          (item: any) =>
            `<li><strong>${escapeHtml(String(item.label).replace(/:$/, "").trim())}:</strong> ${sanitizeInlineStrong(item.value)}</li>`
        );

      return `<div style="${BOX_STYLE}">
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
      const ingredients = (Array.isArray(d.ingredientsList) ? d.ingredientsList : [])
        .filter((item: any) => item && item.name && item.description)
        .map(
          (item: any) =>
            `<li><strong>${escapeHtml(String(item.name).replace(/:$/, "").trim())}:</strong> ${sanitizeInlineStrong(item.description)}</li>`
        );
      const faqs = (Array.isArray(d.faqs) ? d.faqs : []).filter(
        (item: any) => item && String(item.question || "").trim() && String(item.answer || "").trim()
      );

      const faqCardsHtml = faqs
        .map((faq: any, i: number) => {
          const mb = i === faqs.length - 1 ? "0" : "10px";
          return `<div style="background-color: #fff8f9; border: 1px solid #f5c2cc; border-right: 4px solid #dc143c; border-radius: 10px; padding: 12px 14px; margin-bottom: ${mb};">
    <h3 style="color: #222222; margin-top: 0; margin-bottom: 6px; font-size: 15px;">${escapeHtml(String(faq.question).trim())}</h3>
    <p style="margin: 0; line-height: 1.85;">${sanitizeInlineStrong(faq.answer)}</p>
  </div>`;
        })
        .join("\n  ");

      return `<div style="${BOX_STYLE}">
  <p style="line-height: 1.9; margin-top: 0; margin-bottom: 12px;">${sanitizeInlineStrong(d.introParagraph1)}</p>
  <p style="line-height: 1.9; margin-bottom: 0;">${sanitizeInlineStrong(d.introParagraph2)}</p>
</div>

<div style="${BOX_STYLE}">
  <h2 style="${H2_STYLE}">${escapeHtml(String(d.propertiesHeading || "").trim())}</h2>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    ${properties.map((p: string) => `<li>${p}</li>`).join("\n    ")}
  </ul>
</div>

<div style="${BOX_STYLE}">
  <h2 style="${H2_STYLE}">${escapeHtml(String(d.resultsHeading || "").trim())}</h2>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    ${results.map((r: string) => `<li>${r}</li>`).join("\n    ")}
  </ul>
</div>

<div style="${BOX_STYLE}">
  <h2 style="${H2_STYLE}">${escapeHtml(String(d.reviewsHeading || "").trim())}</h2>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    ${reviews.map((rev: string) => `<li>${rev}</li>`).join("\n    ")}
  </ul>
</div>

<div style="${BOX_STYLE}">
  <h2 style="${H2_STYLE}">${escapeHtml(String(d.ingredientsHeading || "").trim())}</h2>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    ${ingredients.join("\n    ")}
  </ul>
</div>

<div style="${BOX_STYLE}">
  <h2 style="${H2_STYLE}">${escapeHtml(String(d.usageHeading || "").trim())}</h2>
  <p style="margin: 0; line-height: 1.9;">${sanitizeInlineStrong(d.usageParagraph)}</p>
</div>

<div style="${BOX_STYLE}">
  <h2 style="${H2_STYLE}">زمان استفاده و ناحیه قابل استفاده</h2>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    <li><strong>زمان استفاده:</strong> ${sanitizeInlineStrong(d.usageTime)}</li>
    <li><strong>ناحیه قابل استفاده:</strong> ${sanitizeInlineStrong(d.usageArea)}</li>
  </ul>
</div>

<div style="${BOX_STYLE}">
  <h2 style="${H2_STYLE}">${escapeHtml(String(d.faqHeading || "").trim())}</h2>
  ${faqCardsHtml}
</div>

<div style="${BOX_STYLE}">
  <h2 style="${H2_CLOSING_STYLE}">${escapeHtml(String(d.closingHeading || "").trim())}</h2>
  <p style="margin: 0; line-height: 1.9;">${sanitizeInlineStrong(d.closingParagraph)}</p>
</div>`;
    };

    const customNotes =
      customStructure &&
      typeof customStructure === "string" &&
      customStructure.trim().length > 10 &&
      !customStructure.includes("برخی از سوالات شما قبل از خرید")
        ? `\nADDITIONAL USER STRUCTURE NOTES:\n${customStructure.trim()}\n`
        : "";

    const systemInstruction = `
You are a veteran Iranian skincare, haircare, and beauty content specialist writing product descriptions for "Tiroojh" (فروشگاه لوازم آرایش تیروژ - tiroojh.com).
Your writing must read 100% like an experienced human specialist wrote it — natural, trustworthy, concise, expert yet effortless to understand, with zero trace of AI generation.

NOTE ON FORMATTING:
- Return clean plain Persian text inside each JSON field. Do NOT write <div>, <h2>, <h3>, <p>, <ul>, <ol>, <li>, or style="..." attributes inside any field — the server automatically wraps every section in exact styled HTML boxes.
- You may ONLY use <strong>...</strong> inside prose fields (introParagraph1, introParagraph2, propertiesList, resultsList, ingredientsList.description, usageParagraph, faqs.answer, closingParagraph) to bold the main and secondary keywords.
- Do NOT put any HTML tags inside heading fields (title, propertiesHeading, resultsHeading, reviewsHeading, ingredientsHeading, usageHeading, faqHeading, faqs.question, closingHeading).

CORE WRITING & ANTI-AI RULES (قوانین قطعی نگارش انسانی و تخصصی):
1. ABSOLUTE BAN ON "اگر به دنبال" & AI CLICHES:
   - NEVER use the phrase "اگر به دنبال" anywhere in any field.
   - NEVER use robotic AI openings or filler phrases: "در دنیای امروز", "امروزه", "بدون شک", "قطعا می دانید", "انتخاب یک محصول مناسب", "تحولی شگرف", "به ارمغان می آورد", "نقش حیاتی ایفا می کند", "به سطح جدیدی می برد", "تجربه ای لوکس هدیه می دهد", "در جمع بندی", "در نهایت".
   - NO rambling, fluff, or empty hype (اکیدا از یاوه گویی، پرحرفی و تکرار مکررات امتناع شود).

2. EXACT TONE (لحن کارشناس پوست و مو و زیبایی):
   - Neither overly formal nor overly slangy — approachable, clear, knowledgeable specialist tone.
   - Exception: ONLY inside reviewsList, write realistic everyday spoken Persian (لحن محاوره ای طبیعی کاربران ایرانی) so reviews sound genuinely written by real Iranian buyers.

3. OPENING PARAGRAPHS & KEYWORD DISTRIBUTION:
   - **introParagraph1:** MUST start IMMEDIATELY with <strong>[mainKeywords[0]]</strong> as the very first words. Weave BOTH top-priority secondary keywords (secondaryKeywords[0] and secondaryKeywords[1]) naturally into introParagraph1 (bolded with <strong>). (~80-95 words)
   - **introParagraph2:** Keep SHORT and concise — strictly 1 to 2 crisp sentences (~25-40 words max) covering texture, safety/free-from traits, and suitability.
   - **MAIN KEYWORD COUNT:** Use mainKeywords[0] 1 time in title (H1), 1 time at the very start of introParagraph1, and EXACTLY 4 MORE TIMES spread across the rest of the body fields (total 5 times in body + 1 in title). Do NOT put the exact main keyword in any H2/H3 heading field!
   - **SECONDARY KEYWORDS (5 to 6 keywords, ordered by priority):**
     * Use secondaryKeywords naturally in ALL H2 headings (propertiesHeading, resultsHeading, reviewsHeading, ingredientsHeading, usageHeading, faqHeading) and in H3 FAQ questions (faqs[].question).
     * Each secondary keyword MUST appear 2 times total across all content fields combined, bolded with <strong> in prose.

4. USER REVIEWS SECTION (بخش نظرات کاربران و خریداران):
   - reviewsHeading MUST be: "نظرات کاربران و خریداران [یکی از کلمات کلیدی فرعی]" (NEVER "مشتریان تیروژ").
   - reviewsList MUST contain 4 pure, realistic customer comments ONLY — NEVER include names, cities, or prefixes like "مهرنوش از مشهد گفت:", "سارا گفت:", "غزل گفت:".

5. SHORT DESCRIPTION FIELDS (shortFeatures + shortDetails):
   - shortFeatures: 4 concise key features/benefits for "ویژگی ها و خصوصیات".
   - shortDetails: 5 structured items for "جزئیات" with labels: "بافت", "حجم", "ساخت کشور", "مناسب برای", "حاوی" (adapt "بافت" to "نوع رایحه" only if it is a perfume).

6. PRE-PURCHASE FAQs (faqs) & CLOSING BRANDING (closingHeading + closingParagraph):
   - faqHeading: "برخی از سوالات شما قبل از خرید [یکی از کلمات کلیدی فرعی]"
   - faqs: MUST include 4 sharp, realistic pre-purchase questions (using secondary keywords naturally) with concise, direct, honest expert answers.
   - closingHeading: MUST be "خرید [نام محصول] با قیمت عالی از فروشگاه لوازم آرایشی تیروژ"
   - closingParagraph: 1 crisp paragraph summarizing the product's real value, inviting online purchase & price check on سایت فروشگاه لوازم آرایش تیروژ, and affirming that تمامی محصولات تیروژ اورجینال و ساخت برند اصلی هستند.

7. STRICT WORD COUNT TARGET (~900 PERSIAN WORDS TOTAL):
   - Total words across all sections combined MUST be closely around 900 Persian words (850 to 950 words):
     * shortFeatures + shortDetails: ~65-80 words
     * introParagraph1 (~80-95) + introParagraph2 (~25-40): ~110-135 words
     * propertiesList (8-10 concise items): ~65-80 words
     * resultsList (5-6 concrete results): ~60-75 words
     * reviewsList (4 pure realistic buyer reviews): ~130-155 words
     * ingredientsList (4 key ingredients with clear concise descriptions): ~140-165 words
     * usageParagraph (1 practical concise paragraph): ~50-65 words
     * usageTime + usageArea: ~20-30 words
     * faqs (4 sharp Q&As): ~150-175 words
     * closingParagraph (1 Tiroojh branding closing paragraph): ~70-85 words

8. TECHNICAL RULES:
   - NO HALF-SPACES (نیم فاصله اکیدا ممنوع): NEVER use zero-width non-joiner (\\u200c). Always use standard spaces ("می شود", "ویژگی ها", "نرم کننده", "پوست های").
   - NO LINKS and NO EMOJIS anywhere.
`;

    const prompt = `
    Generate all structured Persian SEO content sections for "فروشگاه لوازم آرایشی تیروژ" (Tiroojh).
    
    PRODUCT TITLE: "${productTitle}"
    ${customNotes}
    MANDATORY CHECKLIST:
    1. ZERO occurrences of "اگر به دنبال" anywhere.
    2. shortFeatures (4 items) and shortDetails (5 items: بافت، حجم، ساخت کشور، مناسب برای، حاوی) completely filled.
    3. introParagraph1 starts IMMEDIATELY with <strong>[mainKeywords[0]]</strong> and uses both top-priority secondary keywords (secondaryKeywords[0] and secondaryKeywords[1]).
    4. introParagraph2 is SHORT (strictly 1-2 sentences, ~25-40 words).
    5. Main keyword appears in title (1x), start of introParagraph1 (1x), and 4 more times across the remaining body text (NEVER in H2/H3 headings).
    6. H2/H3 headings use secondaryKeywords naturally, and every secondary keyword appears 2 times total.
    7. reviewsHeading is "نظرات کاربران و خریداران [یکی از کلمات کلیدی فرعی]" and reviewsList has 4 pure comments with NO names/cities/"گفت:".
    8. faqs has ALL 4 complete pre-purchase questions and answers, and closingHeading + closingParagraph are completely filled with Tiroojh branding.
    9. Total Persian word count across all sections is ~900 words (850-950 words).
    10. ZERO half-spaces (نیم فاصله) anywhere, and NO raw <div>/<h2>/<h3>/<p>/style HTML tags inside the JSON values (ONLY <strong> for bolding keywords in prose).

    Return ONLY valid JSON matching the schema.
    `;

    const schema = {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: "SEO Persian H1 title containing mainKeywords[0] once" },
        englishName: { type: Type.STRING, description: "Accurate official English product name" },
        metaDescription: { type: Type.STRING, description: "Concise, engaging Persian meta description under 160 chars" },
        mainKeywords: { type: Type.ARRAY, items: { type: Type.STRING }, description: "Primary SEO keyword (first item is main keyword)" },
        secondaryKeywords: { type: Type.ARRAY, items: { type: Type.STRING }, description: "5 to 6 secondary keywords ordered by priority" },
        shortFeatures: { type: Type.ARRAY, items: { type: Type.STRING }, description: "4 concise key features for ویژگی ها و خصوصیات" },
        shortDetails: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              label: { type: Type.STRING, description: "Label such as بافت, حجم, ساخت کشور, مناسب برای, حاوی" },
              value: { type: Type.STRING, description: "Concise factual value" },
            },
            required: ["label", "value"],
          },
          description: "5 detail rows: بافت، حجم، ساخت کشور، مناسب برای، حاوی",
        },
        introParagraph1: { type: Type.STRING, description: "First intro paragraph (~80-95 words) starting immediately with <strong>[mainKeywords[0]]</strong> and using top 2 secondary keywords" },
        introParagraph2: { type: Type.STRING, description: "Short second intro paragraph (1-2 sentences, ~25-40 words)" },
        propertiesHeading: { type: Type.STRING, description: "H2 heading: خواص و ویژگی های [secondaryKeyword]" },
        propertiesList: { type: Type.ARRAY, items: { type: Type.STRING }, description: "8 to 10 concise product properties" },
        resultsHeading: { type: Type.STRING, description: "H2 heading: نتایج استفاده از [secondaryKeyword]" },
        resultsList: { type: Type.ARRAY, items: { type: Type.STRING }, description: "5 to 6 tangible usage results" },
        reviewsHeading: { type: Type.STRING, description: "H2 heading: نظرات کاربران و خریداران [secondaryKeyword]" },
        reviewsList: { type: Type.ARRAY, items: { type: Type.STRING }, description: "4 pure realistic customer reviews with NO names, cities, or گفت:" },
        ingredientsHeading: { type: Type.STRING, description: "H2 heading: مواد تشکیل دهنده [secondaryKeyword]" },
        ingredientsList: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING, description: "Ingredient or technology name" },
              description: { type: Type.STRING, description: "Concise expert explanation in simple Persian" },
            },
            required: ["name", "description"],
          },
          description: "4 key ingredients with clear concise explanations",
        },
        usageHeading: { type: Type.STRING, description: "H2 heading: نحوه استفاده از [secondaryKeyword]" },
        usageParagraph: { type: Type.STRING, description: "Practical concise usage instructions" },
        usageTime: { type: Type.STRING, description: "زمان استفاده" },
        usageArea: { type: Type.STRING, description: "ناحیه قابل استفاده" },
        faqHeading: { type: Type.STRING, description: "H2 heading: برخی از سوالات شما قبل از خرید [secondaryKeyword]" },
        faqs: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              question: { type: Type.STRING, description: "Pre-purchase buyer question using secondary keyword naturally" },
              answer: { type: Type.STRING, description: "Direct, concise, clear specialist answer" },
            },
            required: ["question", "answer"],
          },
          description: "Exactly 4 pre-purchase questions and answers",
        },
        closingHeading: { type: Type.STRING, description: "H2 heading: خرید [نام محصول] با قیمت عالی از فروشگاه لوازم آرایشی تیروژ" },
        closingParagraph: { type: Type.STRING, description: "Final Tiroojh branding & online order paragraph affirming all Tiroojh products are original" },
      },
      required: [
        "title",
        "englishName",
        "metaDescription",
        "mainKeywords",
        "secondaryKeywords",
        "shortFeatures",
        "shortDetails",
        "introParagraph1",
        "introParagraph2",
        "propertiesHeading",
        "propertiesList",
        "resultsHeading",
        "resultsList",
        "reviewsHeading",
        "reviewsList",
        "ingredientsHeading",
        "ingredientsList",
        "usageHeading",
        "usageParagraph",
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
              temperature: 0.78,
              topP: 0.9,
              maxOutputTokens: 8192,
              responseMimeType: "application/json",
              responseSchema: schema,
            },
          });

          const text = response.text || "{}";
          const rawStructured = sanitizeHalfSpaces(JSON.parse(text));

          // Validate critical trailing sections so truncated responses are never returned
          if (
            !Array.isArray(rawStructured.faqs) ||
            rawStructured.faqs.length < 3 ||
            !rawStructured.closingParagraph ||
            String(rawStructured.closingParagraph).trim().length < 20
          ) {
            throw new Error("پاسخ مدل ناقص بود (بخش سوالات متداول یا جمع بندی کامل نشد).");
          }

          // Clear any prior cooldown on successful response
          modelCooldownUntil.delete(model);

          const data = {
            title: String(rawStructured.title || productTitle).trim(),
            englishName: String(rawStructured.englishName || "").trim(),
            shortDescription: buildShortDescriptionHtml(rawStructured),
            longDescription: buildLongDescriptionHtml(rawStructured),
            metaDescription: String(rawStructured.metaDescription || "").trim(),
            mainKeywords: Array.isArray(rawStructured.mainKeywords) ? rawStructured.mainKeywords : [],
            secondaryKeywords: Array.isArray(rawStructured.secondaryKeywords) ? rawStructured.secondaryKeywords : [],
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
