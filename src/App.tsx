/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState } from "react";
import { 
  Search, 
  FileText, 
  Download, 
  Loader2, 
  CheckCircle2, 
  AlertCircle,
  LayoutGrid,
  Settings,
  ArrowLeft,
  Wand2,
  Copy,
  Trash2,
  ExternalLink,
  Globe,
  Key,
  User,
  UploadCloud,
  Send,
  HelpCircle,
  Info,
  Package
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { Document, Packer, Paragraph, TextRun, HeadingLevel } from "docx";
import { saveAs } from "file-saver";
import { generateProductSEO, ProductContent } from "./services/geminiService";
import { findWordPressProductId, updateWordPressProduct, testWordPressConnection, cleanWpConfig, WordPressConfig } from "./services/wordpressService";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

function sanitizePreviewHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "");
}

interface Product {
  title: string;
  url: string;
  imageUrl?: string;
  status: "idle" | "generating" | "completed" | "error" | "uploading" | "uploaded" | "publishing" | "published";
  result?: ProductContent;
  error?: string;
  wpId?: number;
}

export default function App() {
  const [url, setUrl] = useState("");
  const [wpConfig, setWpConfig] = useState<WordPressConfig>({
    url: "https://tiroojh.com",
    consumerKey: "ck_70a8de9ddd691f47e6226e621e71b997437c22f6",
    consumerSecret: "cs_1e17087bef1c257b0faf60dfde5f4b6bebbfb007"
  });
  const [wpStatus, setWpStatus] = useState<{ loading: boolean; success?: boolean; user?: string; error?: string }>({
    loading: false
  });
  const defaultBoxedStructure = `<div style="border: 1.5px solid #dc143c; border-radius: 14px; padding: 10px 8px; margin: 12px 0; background-color: #ffffff; letter-spacing: -1.5px;">
  <p style="line-height: 1.9; margin-top: 0; margin-bottom: 12px;"><strong>[کلمه کلیدی اصلی]</strong> [پاراگراف اول با شروع مستقیم از کلمه کلیدی اصلی + ۲ کلمه کلیدی فرعی اولویت دار]</p>
  <p style="line-height: 1.9; margin-bottom: 0;">[پاراگراف دوم کوتاه در ۱ تا ۲ جمله]</p>
</div>

<div style="border: 1.5px solid #dc143c; border-radius: 14px; padding: 10px 8px; margin: 12px 0; background-color: #ffffff; letter-spacing: -1.5px;">
  <h2 style="color: #dc143c; margin-top: 0; margin-bottom: 14px; font-size: 18px; border-bottom: 1px solid #f5c2cc; padding-bottom: 8px;">خواص و ویژگی های [کلمه کلیدی فرعی]</h2>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    <li>[خاصیت ۱]</li>
    <li>[خاصیت ۲]</li>
    <li>[خاصیت ۳]</li>
    <li>[خاصیت ۴]</li>
    <li>[خاصیت ۵]</li>
    <li>[خاصیت ۶]</li>
    <li>[خاصیت ۷]</li>
    <li>[خاصیت ۸]</li>
  </ul>
</div>

<div style="border: 1.5px solid #dc143c; border-radius: 14px; padding: 10px 8px; margin: 12px 0; background-color: #ffffff; letter-spacing: -1.5px;">
  <h2 style="color: #dc143c; margin-top: 0; margin-bottom: 14px; font-size: 18px; border-bottom: 1px solid #f5c2cc; padding-bottom: 8px;">نتایج استفاده از [کلمه کلیدی فرعی]</h2>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    <li>[نتیجه ۱]</li>
    <li>[نتیجه ۲]</li>
    <li>[نتیجه ۳]</li>
    <li>[نتیجه ۴]</li>
    <li>[نتیجه ۵]</li>
  </ul>
</div>

<div style="border: 1.5px solid #dc143c; border-radius: 14px; padding: 10px 8px; margin: 12px 0; background-color: #ffffff; letter-spacing: -1.5px;">
  <h2 style="color: #dc143c; margin-top: 0; margin-bottom: 14px; font-size: 18px; border-bottom: 1px solid #f5c2cc; padding-bottom: 8px;">نظرات کاربران و خریداران [کلمه کلیدی فرعی]</h2>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    <li>[فقط متن نظر واقعی خریدار ۱ بدون نام و شهر و گفت]</li>
    <li>[فقط متن نظر واقعی خریدار ۲ بدون نام و شهر و گفت]</li>
    <li>[فقط متن نظر واقعی خریدار ۳ بدون نام و شهر و گفت]</li>
    <li>[فقط متن نظر واقعی خریدار ۴ بدون نام و شهر و گفت]</li>
  </ul>
</div>

<div style="border: 1.5px solid #dc143c; border-radius: 14px; padding: 10px 8px; margin: 12px 0; background-color: #ffffff; letter-spacing: -1.5px;">
  <h2 style="color: #dc143c; margin-top: 0; margin-bottom: 14px; font-size: 18px; border-bottom: 1px solid #f5c2cc; padding-bottom: 8px;">مواد تشکیل دهنده [کلمه کلیدی فرعی]</h2>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    <li><strong>[ماده موثره ۱]:</strong> [توضیح کوتاه و تخصصی به زبان ساده]</li>
    <li><strong>[ماده موثره ۲]:</strong> [توضیح کوتاه و تخصصی به زبان ساده]</li>
    <li><strong>[ماده موثره ۳]:</strong> [توضیح کوتاه و تخصصی به زبان ساده]</li>
    <li><strong>[ماده موثره ۴]:</strong> [توضیح کوتاه و تخصصی به زبان ساده]</li>
  </ul>
</div>

<div style="border: 1.5px solid #dc143c; border-radius: 14px; padding: 10px 8px; margin: 12px 0; background-color: #ffffff; letter-spacing: -1.5px;">
  <h2 style="color: #dc143c; margin-top: 0; margin-bottom: 14px; font-size: 18px; border-bottom: 1px solid #f5c2cc; padding-bottom: 8px;">نحوه استفاده از [کلمه کلیدی فرعی]</h2>
  <p style="margin: 0; line-height: 1.9;">[دستورالعمل دقیق، کوتاه و کاربردی نحوه مصرف]</p>
</div>

<div style="border: 1.5px solid #dc143c; border-radius: 14px; padding: 10px 8px; margin: 12px 0; background-color: #ffffff; letter-spacing: -1.5px;">
  <h2 style="color: #dc143c; margin-top: 0; margin-bottom: 14px; font-size: 18px; border-bottom: 1px solid #f5c2cc; padding-bottom: 8px;">زمان استفاده و ناحیه قابل استفاده</h2>
  <ul style="margin: 0; padding-right: 20px; line-height: 1.9;">
    <li><strong>زمان استفاده:</strong> [صبح و شب / روزانه / ...]</li>
    <li><strong>ناحیه قابل استفاده:</strong> [صورت و گردن (به جز دور چشم) / ...]</li>
  </ul>
</div>

<div style="border: 1.5px solid #dc143c; border-radius: 14px; padding: 10px 8px; margin: 12px 0; background-color: #ffffff; letter-spacing: -1.5px;">
  <h2 style="color: #dc143c; margin-top: 0; margin-bottom: 16px; font-size: 18px; border-bottom: 1px solid #f5c2cc; padding-bottom: 8px;">برخی از سوالات شما قبل از خرید [کلمه کلیدی فرعی]</h2>
  <div style="background-color: #fff8f9; border: 1px solid #f5c2cc; border-right: 4px solid #dc143c; border-radius: 10px; padding: 14px 16px; margin-bottom: 12px;">
    <h3 style="color: #222222; margin-top: 0; margin-bottom: 6px; font-size: 15px;">[سوال ۱ با کلمه کلیدی فرعی؟]</h3>
    <p style="margin: 0; line-height: 1.85;">[پاسخ کوتاه و شفاف]</p>
  </div>
  <div style="background-color: #fff8f9; border: 1px solid #f5c2cc; border-right: 4px solid #dc143c; border-radius: 10px; padding: 14px 16px; margin-bottom: 12px;">
    <h3 style="color: #222222; margin-top: 0; margin-bottom: 6px; font-size: 15px;">[سوال ۲ با کلمه کلیدی فرعی؟]</h3>
    <p style="margin: 0; line-height: 1.85;">[پاسخ کوتاه و شفاف]</p>
  </div>
  <div style="background-color: #fff8f9; border: 1px solid #f5c2cc; border-right: 4px solid #dc143c; border-radius: 10px; padding: 14px 16px; margin-bottom: 12px;">
    <h3 style="color: #222222; margin-top: 0; margin-bottom: 6px; font-size: 15px;">[سوال ۳؟]</h3>
    <p style="margin: 0; line-height: 1.85;">[پاسخ کوتاه و شفاف]</p>
  </div>
  <div style="background-color: #fff8f9; border: 1px solid #f5c2cc; border-right: 4px solid #dc143c; border-radius: 10px; padding: 14px 16px; margin-bottom: 0;">
    <h3 style="color: #222222; margin-top: 0; margin-bottom: 6px; font-size: 15px;">[سوال ۴؟]</h3>
    <p style="margin: 0; line-height: 1.85;">[پاسخ کوتاه و شفاف]</p>
  </div>
</div>

<div style="border: 1.5px solid #dc143c; border-radius: 14px; padding: 10px 8px; margin: 12px 0; background-color: #ffffff; letter-spacing: -1.5px;">
  <h2 style="color: #dc143c; margin-top: 0; margin-bottom: 12px; font-size: 18px; border-bottom: 2px solid #dc143c; padding-bottom: 8px;">خرید [نام محصول] با قیمت عالی از فروشگاه لوازم آرایشی تیروژ</h2>
  <p style="margin: 0; line-height: 1.9;">[پاراگراف جمع بندی نهایی، تاکید روی برندینگ فروشگاه لوازم آرایش تیروژ، ثبت سفارش آنلاین و تضمین اورجینال بودن تمامی محصولات تیروژ]</p>
</div>`;

  const [structure, setStructure] = useState(defaultBoxedStructure);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  const sampleStructure = defaultBoxedStructure;

  const [showWpGuide, setShowWpGuide] = useState(false);

  const handleScrape = async () => {
    if (!url) return;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/scrape", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = await response.json();
      if (data.error) throw new Error(data.error);
      
      setProducts(data.products.map((p: any) => ({ ...p, status: "idle", wpId: p.wpId })));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const generateForProduct = async (index: number): Promise<"ok" | "daily_quota" | "error"> => {
    const product = products[index];
    if (product.status === "generating") return "ok";

    setProducts(prev => {
      const next = [...prev];
      next[index] = { ...next[index], status: "generating", error: undefined };
      return next;
    });

    try {
      const result = await generateProductSEO(product.title, structure);
      setProducts(prev => {
        const next = [...prev];
        next[index] = { ...next[index], status: "completed", result, error: undefined };
        return next;
      });
      return "ok";
    } catch (err: any) {
      const errMessage = err?.message || "خطا در برقراری ارتباط با هوش مصنوعی";
      const shouldStopBulk = Boolean(err?.isDailyQuota || err?.isAuthError);
      if (!shouldStopBulk) {
        console.error(`Error generating SEO for product ${index}:`, err);
      }
      setProducts(prev => {
        const next = [...prev];
        next[index] = { ...next[index], status: "error", error: errMessage };
        return next;
      });
      if (shouldStopBulk) {
        setError(errMessage);
        return "daily_quota";
      }
      return "error";
    }
  };

  const generateAll = async () => {
    setError(null);
    let generatedAny = false;
    for (let i = 0; i < products.length; i++) {
      if (!["completed", "uploaded", "published"].includes(products[i].status)) {
        if (generatedAny) {
          // Gentle pacing between products during bulk runs to stay within free-tier RPM limits
          await new Promise((resolve) => setTimeout(resolve, 3000));
        }
        const outcome = await generateForProduct(i);
        generatedAny = true;
        if (outcome === "daily_quota") {
          break;
        }
      }
    }
  };

  const downloadWord = async (product: Product) => {
    if (!product.result) return;

    const doc = new Document({
      sections: [
        {
          properties: {},
          children: [
            new Paragraph({
              text: product.result.title,
              heading: HeadingLevel.HEADING_1,
            }),
            new Paragraph({
              children: [
                new TextRun({ text: "نام انگلیسی: ", bold: true }),
                new TextRun(product.result.englishName),
              ],
            }),
            new Paragraph({ text: "" }),
            new Paragraph({ text: "توضیح کوتاه:", heading: HeadingLevel.HEADING_2 }),
            ...product.result.shortDescription
              .replace(/<\/(p|li|h2|h3|div)>/gi, "\n")
              .split("\n")
              .map(l => l.replace(/<[^>]*>/g, "").trim())
              .filter(Boolean)
              .map(text => new Paragraph({ text })),
            new Paragraph({ text: "" }),
            new Paragraph({ text: "توضیحات اصلی:", heading: HeadingLevel.HEADING_2 }),
            ...product.result.longDescription
              .replace(/<\/(h2|h3|p|li|div)>/gi, "</$1>\n")
              .split("\n")
              .map(line => line.trim())
              .filter(Boolean)
              .map(line => {
                const cleanLine = line.replace(/<[^>]*>/g, "").trim();
                if (!cleanLine) return null;
                if (/<h2[\s>]/i.test(line) || line.startsWith("## ")) {
                  return new Paragraph({
                    text: cleanLine.replace(/^##\s*/, ""),
                    heading: HeadingLevel.HEADING_2,
                  });
                }
                if (/<h3[\s>]/i.test(line) || line.startsWith("### ")) {
                  return new Paragraph({
                    text: cleanLine.replace(/^###\s*/, ""),
                    heading: HeadingLevel.HEADING_3,
                  });
                }
                if (/<li[\s>]/i.test(line)) {
                  return new Paragraph({ text: `• ${cleanLine}` });
                }
                return new Paragraph({ text: cleanLine });
              })
              .filter((p): p is Paragraph => p !== null),
            new Paragraph({ text: "" }),
            new Paragraph({ text: "توضیحات متا (SEO):", heading: HeadingLevel.HEADING_2 }),
            new Paragraph({ text: product.result.metaDescription }),
          ],
        },
      ],
    });

    const blob = await Packer.toBlob(doc);
    saveAs(blob, `${product.title}.docx`);
  };

  const copyToClipboard = (text: string, index: number) => {
    navigator.clipboard.writeText(text);
    setCopiedIndex(index);
    setTimeout(() => setCopiedIndex(null), 2000);
  };

  const clearAll = () => {
    setProducts([]);
    setUrl("");
    setError(null);
  };

  const handleTestConnection = async () => {
    const cleaned = cleanWpConfig(wpConfig);
    setWpConfig(cleaned);
    setWpStatus({ loading: true, error: undefined });
    try {
      const result = await testWordPressConnection(cleaned);
      setWpStatus({ 
        loading: false, 
        success: result.success, 
        user: result.user, 
        error: result.error 
      });
    } catch (err: any) {
      setWpStatus({ loading: false, success: false, error: err?.message || "خطا در برقراری ارتباط" });
    }
  };

  const uploadToWordPress = async (index: number) => {
    const product = products[index];
    if (!product.result || !wpConfig.url) return;

    setProducts(prev => {
      const next = [...prev];
      next[index] = { ...next[index], status: "uploading" };
      return next;
    });

    try {
      let wpId = product.wpId;
      if (!wpId) {
        wpId = await findWordPressProductId(wpConfig, product.title, product.url) || undefined;
      }

      if (!wpId) throw new Error("محصول در وردپرس پیدا نشد. لطفاً از صحت نام محصول در سایت مطمئن شوید.");

      const success = await updateWordPressProduct(wpConfig, wpId, product.result, 'draft');
      if (!success) throw new Error("خطا در آپلود محتوا به وردپرس.");

      setProducts(prev => {
        const next = [...prev];
        next[index] = { ...next[index], status: "uploaded", wpId };
        return next;
      });
    } catch (err: any) {
      setProducts(prev => {
        const next = [...prev];
        next[index] = { ...next[index], status: "error", error: err.message };
        return next;
      });
    }
  };

  const publishInWordPress = async (index: number) => {
    const product = products[index];
    if (!product.wpId || !wpConfig.url) return;

    setProducts(prev => {
      const next = [...prev];
      next[index] = { ...next[index], status: "publishing" };
      return next;
    });

    try {
      const success = await updateWordPressProduct(wpConfig, product.wpId, product.result!, 'publish');
      if (!success) throw new Error("خطا در انتشار محصول.");

      setProducts(prev => {
        const next = [...prev];
        next[index] = { ...next[index], status: "published" };
        return next;
      });
    } catch (err: any) {
      setProducts(prev => {
        const next = [...prev];
        next[index] = { ...next[index], status: "error", error: err.message };
        return next;
      });
    }
  };

  return (
    <div className="min-h-screen bg-neutral-50 font-sans pb-20">
      {/* Header */}
      <header className="bg-white border-b border-neutral-200 sticky top-0 z-10">
        <div className="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 bg-emerald-600 rounded-lg flex items-center justify-center">
              <Wand2 className="text-white w-5 h-5" />
            </div>
            <h1 className="text-xl font-bold text-neutral-900">تولید محتوای سئو وردپرس</h1>
          </div>
          <div className="flex items-center gap-3">
            <a
              href="/api/download-plugin"
              download="tirooj-ai-seo.zip"
              className="px-3.5 py-1.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm hover:shadow transition-all"
              title="دانلود فایل ZIP افزونه برای نصب مستقیم روی وردپرس"
            >
              <Download className="w-4 h-4" />
              <span>دانلود فایل ZIP افزونه وردپرس</span>
            </a>
            <span className="text-xs text-neutral-400 hidden sm:inline">|</span>
            <span className="text-xs text-neutral-500 hidden sm:inline">Gemini AI</span>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Sidebar: Configuration */}
          <div className="lg:col-span-1 space-y-6">
            <section className="bg-white p-6 rounded-2xl shadow-sm border border-neutral-200">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <Globe className="w-5 h-5 text-blue-600" />
                  <h2 className="font-bold">اتصال به وردپرس</h2>
                </div>
                <button 
                  onClick={() => setShowWpGuide(!showWpGuide)}
                  className="text-neutral-400 hover:text-blue-600 transition-colors"
                >
                  <HelpCircle className="w-5 h-5" />
                </button>
              </div>

              {showWpGuide && (
                <motion.div 
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  className="mb-4 p-3 bg-blue-50 rounded-xl text-[11px] text-blue-800 leading-relaxed border border-blue-100"
                >
                  <p className="font-bold mb-1 flex items-center gap-1">
                    <Info className="w-3 h-3" /> راهنمای اتصال:
                  </p>
                  <ol className="list-decimal list-inside space-y-1">
                    <li>به پیشخوان وردپرس بروید.</li>
                    <li>به بخش <b>ووکامرس {">"} پیکربندی {">"} پیشرفته {">"} کلیدهای REST API</b> بروید.</li>
                    <li>یک کلید جدید با دسترسی <b>خواندن/نوشتن</b> بسازید.</li>
                    <li>کلید مصرف‌کننده (ck) و رمز مصرف‌کننده (cs) را اینجا وارد کنید.</li>
                  </ol>
                </motion.div>
              )}

              <div className="space-y-3">
                <div>
                  <div className="flex justify-between items-center mb-1">
                    <label className="block text-[10px] font-bold text-neutral-500 uppercase">آدرس سایت وردپرس</label>
                    <span className="text-[10px] text-neutral-400">مثال: https://tiroojh.com</span>
                  </div>
                  <input
                    type="text"
                    value={wpConfig.url}
                    onChange={(e) => setWpConfig({ ...wpConfig, url: e.target.value })}
                    onBlur={() => setWpConfig(prev => ({ ...prev, url: cleanWpConfig(prev).url }))}
                    placeholder="https://tiroojh.com"
                    className="w-full px-3 py-2 bg-neutral-50 border border-neutral-200 rounded-xl text-sm outline-none focus:ring-2 focus:ring-blue-500 font-mono text-left dir-ltr"
                  />
                </div>
                <div>
                  <div className="flex justify-between items-center mb-1">
                    <label className="block text-[10px] font-bold text-neutral-500 uppercase">کلید مصرف کننده (Consumer Key)</label>
                    <span className="text-[10px] text-neutral-400">شروع با ck_</span>
                  </div>
                  <input
                    type="text"
                    value={wpConfig.consumerKey}
                    onChange={(e) => setWpConfig({ ...wpConfig, consumerKey: e.target.value })}
                    onBlur={() => setWpConfig(prev => ({ ...prev, consumerKey: cleanWpConfig(prev).consumerKey }))}
                    placeholder="ck_xxxxxxxxxxxxxxxx"
                    className="w-full px-3 py-2 bg-neutral-50 border border-neutral-200 rounded-xl text-sm outline-none focus:ring-2 focus:ring-blue-500 font-mono text-left dir-ltr"
                  />
                </div>
                <div>
                  <div className="flex justify-between items-center mb-1">
                    <label className="block text-[10px] font-bold text-neutral-500 uppercase">رمز مصرف کننده (Consumer Secret)</label>
                    <span className="text-[10px] text-neutral-400">شروع با cs_</span>
                  </div>
                  <input
                    type="password"
                    value={wpConfig.consumerSecret}
                    onChange={(e) => setWpConfig({ ...wpConfig, consumerSecret: e.target.value })}
                    onBlur={() => setWpConfig(prev => ({ ...prev, consumerSecret: cleanWpConfig(prev).consumerSecret }))}
                    placeholder="cs_xxxxxxxxxxxxxxxx"
                    className="w-full px-3 py-2 bg-neutral-50 border border-neutral-200 rounded-xl text-sm outline-none focus:ring-2 focus:ring-blue-500 font-mono text-left dir-ltr"
                  />
                </div>

                <p className="text-[11px] text-neutral-500 leading-relaxed bg-neutral-50 p-2.5 rounded-xl border border-neutral-200/60">
                  💡 <b>نکته مهم:</b> دسترسی کلید در ووکامرس حتماً باید روی <b>«خواندن/نوشتن (Read/Write)»</b> برای کاربر <b>مدیر (Administrator)</b> باشد.
                </p>

                <button
                  onClick={handleTestConnection}
                  disabled={wpStatus.loading || !wpConfig.url}
                  className={cn(
                    "w-full py-2.5 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2",
                    wpStatus.success 
                      ? "bg-emerald-600 text-white shadow-sm" 
                      : "bg-blue-600 text-white hover:bg-blue-700 shadow-sm hover:shadow"
                  )}
                >
                  {wpStatus.loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Key className="w-4 h-4" />}
                  {wpStatus.success ? `اتصال موفق (${wpStatus.user})` : "بررسی اتصال (لاگین)"}
                </button>

                {wpStatus.error && (
                  <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 leading-relaxed flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                    <div>{wpStatus.error}</div>
                  </div>
                )}
              </div>
            </section>

            <section className="bg-gradient-to-br from-emerald-500/10 via-teal-500/5 to-transparent p-5 rounded-2xl border border-emerald-200 shadow-sm">
              <div className="flex items-center gap-2 mb-2">
                <Package className="w-5 h-5 text-emerald-700" />
                <h3 className="font-bold text-sm text-emerald-950">افزونه اختصاصی وردپرس (فایل ZIP)</h3>
              </div>
              <p className="text-xs text-neutral-600 leading-relaxed mb-3">
                می‌توانید کل این سیستم را به عنوان افزونه در پیشخوان وردپرس سایت خود نصب کنید تا تمام این امکانات بدون نیاز به این صفحه و مستقیماً داخل منوی وردپرس شما اجرا شود.
              </p>
              <a
                href="/api/download-plugin"
                download="tirooj-ai-seo.zip"
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 shadow-sm hover:shadow"
              >
                <Download className="w-4 h-4" />
                دانلود مستقیم فایل ZIP افزونه
              </a>
            </section>

            <section className="bg-white p-6 rounded-2xl shadow-sm border border-neutral-200">
              <div className="flex items-center gap-2 mb-4">
                <Settings className="w-5 h-5 text-emerald-600" />
                <h2 className="font-bold">تنظیمات اولیه</h2>
              </div>
              
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-neutral-700 mb-1">لینک دسته‌بندی وردپرس</label>
                  <div className="relative">
                    <input
                      type="url"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder="https://example.com/product-category/..."
                      className="w-full pl-3 pr-10 py-2 bg-neutral-50 border border-neutral-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-transparent transition-all outline-none text-sm"
                    />
                    <Search className="absolute right-3 top-2.5 w-4 h-4 text-neutral-400" />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-sm font-medium text-neutral-700">ساختار محتوا (اختیاری)</label>
                    <button 
                      onClick={() => setStructure(sampleStructure)}
                      className="text-[10px] text-emerald-600 hover:underline font-bold"
                    >
                      بارگذاری نمونه
                    </button>
                  </div>
                  <textarea
                    value={structure}
                    onChange={(e) => setStructure(e.target.value)}
                    placeholder="ساختار مورد نظر خود را اینجا وارد کنید..."
                    className="w-full p-3 bg-neutral-50 border border-neutral-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-transparent transition-all outline-none text-sm min-h-[150px] resize-none"
                  />
                  <p className="text-[10px] text-neutral-400 mt-1">
                    اگر خالی بماند، از ساختار پیش‌فرض سئو استفاده می‌شود.
                  </p>
                </div>

                <button
                  onClick={handleScrape}
                  disabled={loading || !url}
                  className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-neutral-300 text-white rounded-xl font-bold transition-all flex items-center justify-center gap-2 shadow-sm mb-2"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                  شناسایی محصولات
                </button>

                {products.length > 0 && (
                  <button
                    onClick={clearAll}
                    className="w-full py-2.5 bg-neutral-100 hover:bg-neutral-200 text-neutral-600 rounded-xl font-bold transition-all flex items-center justify-center gap-2"
                  >
                    <Trash2 className="w-4 h-4" />
                    پاکسازی لیست
                  </button>
                )}
              </div>
            </section>

            {products.length > 0 && (
              <section className="bg-emerald-50 p-6 rounded-2xl border border-emerald-100">
                <h3 className="font-bold text-emerald-900 mb-2">عملیات دسته‌جمعی</h3>
                <p className="text-sm text-emerald-700 mb-4">
                  تعداد {products.length} محصول شناسایی شد. می‌توانید برای همه آن‌ها محتوا تولید کنید.
                </p>
                <button
                  onClick={generateAll}
                  className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold transition-all flex items-center justify-center gap-2"
                >
                  <FileText className="w-4 h-4" />
                  تولید محتوا برای همه
                </button>
              </section>
            )}
          </div>

          {/* Main Content: Product List */}
          <div className="lg:col-span-2 space-y-4">
            <AnimatePresence mode="popLayout">
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  className="p-4 bg-red-50 border border-red-100 rounded-xl flex items-center gap-3 text-red-700"
                >
                  <AlertCircle className="w-5 h-5 shrink-0" />
                  <p className="text-sm">{error}</p>
                </motion.div>
              )}

              {products.length === 0 && !loading && !error && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="flex flex-col items-center justify-center py-20 text-neutral-400"
                >
                  <LayoutGrid className="w-16 h-16 mb-4 opacity-20" />
                  <p>هنوز محصولی شناسایی نشده است.</p>
                  <p className="text-sm">لینک دسته‌بندی را در بخش تنظیمات وارد کنید.</p>
                </motion.div>
              )}

              {products.map((product, idx) => (
                <motion.div
                  key={product.url}
                  layout
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="bg-white rounded-2xl border border-neutral-200 overflow-hidden shadow-sm"
                >
                  <div className="p-5 flex items-start justify-between gap-4">
                    {product.imageUrl && (
                      <img 
                        src={product.imageUrl} 
                        alt={product.title} 
                        className="w-16 h-16 object-cover rounded-xl border border-neutral-200 shrink-0" 
                      />
                    )}
                    <div className="flex-1">
                      <h3 className="font-bold text-neutral-900 mb-1">{product.title}</h3>
                      <a 
                        href={product.url} 
                        target="_blank" 
                        rel="noreferrer"
                        className="text-xs text-emerald-600 hover:underline break-all"
                      >
                        {product.url}
                      </a>
                    </div>
                    <div className="flex items-center gap-2">
                      {product.result && (
                        <>
                          <button
                            onClick={() => uploadToWordPress(idx)}
                            disabled={product.status === "uploading" || product.status === "publishing"}
                            className="px-3 py-1.5 bg-blue-50 text-blue-700 rounded-lg text-xs font-bold flex items-center gap-1 hover:bg-blue-100 transition-colors"
                          >
                            <UploadCloud className="w-3.5 h-3.5" />
                            {product.status === "uploading" ? "در حال آپلود..." : "آپلود پیش‌نویس"}
                          </button>
                          <button
                            onClick={() => copyToClipboard(product.result?.longDescription || "", idx)}
                            className="p-2 text-neutral-500 hover:bg-neutral-100 rounded-lg transition-colors relative"
                            title="کپی محتوا"
                          >
                            {copiedIndex === idx ? <CheckCircle2 className="w-5 h-5 text-emerald-600" /> : <Copy className="w-5 h-5" />}
                          </button>
                          <button
                            onClick={() => downloadWord(product)}
                            className="p-2 text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                            title="دانلود فایل Word"
                          >
                            <Download className="w-5 h-5" />
                          </button>
                        </>
                      )}

                      {(product.status === "uploaded" || product.status === "published" || product.status === "publishing") && (
                        <button
                          onClick={() => publishInWordPress(idx)}
                          disabled={product.status === "published" || product.status === "publishing"}
                          className={cn(
                            "px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors",
                            product.status === "published" 
                              ? "bg-emerald-100 text-emerald-700" 
                              : "bg-emerald-600 text-white hover:bg-emerald-700"
                          )}
                        >
                          {product.status === "publishing" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                          {product.status === "published" ? "منتشر شد" : "انتشار نهایی"}
                        </button>
                      )}

                      <button
                        onClick={() => generateForProduct(idx)}
                        disabled={product.status === "generating"}
                        className={cn(
                          "px-4 py-1.5 rounded-lg text-sm font-bold transition-all flex items-center gap-2",
                          product.result
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-100 hover:bg-emerald-100"
                            : "bg-neutral-100 text-neutral-700 hover:bg-neutral-200"
                        )}
                      >
                        {product.status === "generating" ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : product.result ? (
                          <CheckCircle2 className="w-4 h-4" />
                        ) : (
                          <FileText className="w-4 h-4" />
                        )}
                        {product.status === "generating"
                          ? "در حال تولید..."
                          : product.result
                          ? "تولید مجدد"
                          : "تولید محتوا"}
                      </button>
                    </div>
                  </div>

                  {product.error && (
                    <div className="mx-5 mb-4 p-3 bg-red-50 border border-red-100 rounded-xl flex items-start gap-2 text-xs text-red-700 overflow-hidden">
                      <AlertCircle className="w-4 h-4 shrink-0 text-red-500 mt-0.5" />
                      <span className="break-words min-w-0 leading-relaxed">{product.error}</span>
                    </div>
                  )}

                  {product.result && (
                    <div className="px-5 pb-5 border-t border-neutral-100 pt-4">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                        <div className="p-3 bg-neutral-50 rounded-xl">
                          <span className="text-[10px] uppercase tracking-wider text-neutral-400 font-bold block mb-1">عنوان سئو (H1)</span>
                          <p className="text-sm font-bold text-neutral-800">{product.result.title}</p>
                        </div>
                        <div className="p-3 bg-neutral-50 rounded-xl">
                          <span className="text-[10px] uppercase tracking-wider text-neutral-400 font-bold block mb-1">نام انگلیسی (Custom Field)</span>
                          <p className="text-sm font-mono text-neutral-600">{product.result.englishName}</p>
                        </div>
                      </div>

                      <div className="space-y-4">
                        <div className="p-3 bg-blue-50/50 rounded-xl border border-blue-100">
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-[10px] uppercase tracking-wider text-blue-600 font-bold flex items-center gap-1.5">
                              <span className="w-1.5 h-1.5 rounded-full bg-blue-500 inline-block"></span>
                              توضیح کوتاه (ارسال خودکار در پیش‌نویس ووکامرس)
                            </span>
                            <button
                              onClick={() => copyToClipboard(product.result?.shortDescription || "", idx + 10000)}
                              className="text-[11px] text-blue-600 hover:text-blue-800 font-medium flex items-center gap-1"
                              title="کپی توضیح کوتاه"
                            >
                              <Copy className="w-3 h-3" />
                              {copiedIndex === idx + 10000 ? "کپی شد" : "کپی"}
                            </button>
                          </div>
                          <div className="markdown-body text-xs" dangerouslySetInnerHTML={{ __html: sanitizePreviewHtml(product.result.shortDescription) }} />
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div className="p-3 bg-neutral-50 rounded-xl">
                            <span className="text-[10px] uppercase tracking-wider text-neutral-400 font-bold block mb-1">کلمات کلیدی اصلی</span>
                            <div className="flex flex-wrap gap-1">
                              {product.result.mainKeywords.map(k => (
                                <span key={k} className="px-2 py-0.5 bg-emerald-100 text-emerald-700 text-[10px] rounded-md font-medium">{k}</span>
                              ))}
                            </div>
                          </div>
                          <div className="p-3 bg-neutral-50 rounded-xl">
                            <span className="text-[10px] uppercase tracking-wider text-neutral-400 font-bold block mb-1">کلمات کلیدی فرعی</span>
                            <div className="flex flex-wrap gap-1">
                              {product.result.secondaryKeywords.map(k => (
                                <span key={k} className="px-2 py-0.5 bg-neutral-200 text-neutral-700 text-[10px] rounded-md font-medium">{k}</span>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="p-3 bg-neutral-50 rounded-xl">
                          <span className="text-[10px] uppercase tracking-wider text-neutral-400 font-bold block mb-1">توضیحات متا (Meta Description)</span>
                          <p className="text-xs text-neutral-600 italic">{product.result.metaDescription}</p>
                        </div>

                        <div className="max-h-[420px] overflow-y-auto pr-2 custom-scrollbar">
                          <span className="text-[10px] uppercase tracking-wider text-neutral-400 font-bold block mb-2">توضیحات اصلی (Long Description)</span>
                          <div
                            className="markdown-body text-sm"
                            dangerouslySetInnerHTML={{ __html: sanitizePreviewHtml(product.result.longDescription) }}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </div>
      </main>
    </div>
  );
}
