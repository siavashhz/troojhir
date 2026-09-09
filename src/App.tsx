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
  Info
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import Markdown from "react-markdown";
import { Document, Packer, Paragraph, TextRun, HeadingLevel } from "docx";
import { saveAs } from "file-saver";
import { generateProductSEO, ProductContent } from "./services/geminiService";
import { findWordPressProductId, updateWordPressProduct, testWordPressConnection, WordPressConfig } from "./services/wordpressService";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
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
  const [structure, setStructure] = useState(`
<p><strong>نام انگلیسی محصول:</strong> [English Name]</p>
<h1>✅ [Persian Name] | [English Name]</h1>
[Introduction Paragraph]

<h2>✅ معرفی ویژگی های [Product Name]</h2>
<ul>
  <li>[Feature 1]</li>
  <li>[Feature 2]</li>
</ul>

<h2>✅ مزایای استفاده از [Product Name]</h2>
<ul>
  <li>[Benefit 1]</li>
  <li>[Benefit 2]</li>
</ul>

<h2>✅ نحوه استفاده</h2>
<ol>
  <li>[Step 1]</li>
</ol>

<h2>✅ نظرات کاربران و خریداران</h2>
<ul>
  <li>«[Review 1]»</li>
</ul>

<h2>✅ پرسش های متداول کاربران و خریداران</h2>
<h3>[Question 1]</h3>
<p>[Answer 1]</p>

<h2>✅ توصیه تخصصی «سارا احمدی» کارشناس عطر تیروژ</h2>
<p>[Expert Advice]</p>

<h2>✅ خرید + قیمت [Product Name]</h2>
<p>[Purchase Info]</p>

<h2>✅ ویژگی ها</h2>
<ul>
  <li>برند: [Brand]</li>
</ul>

<h3>✅ جزئیات محصول</h3>
<ul>
  <li>نام کامل: [Full Name]</li>
</ul>

<meta name="description" content="[SEO Description]">
  `);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  const sampleStructure = `ساختار پیشنهادی:
- نام انگلیسی محصول
- عنوان اصلی با ✅
- مقدمه جذاب
- لیست ویژگی‌ها (H2)
- لیست مزایا (H2)
- نحوه استفاده (H2)
- نظرات کاربران (H2)
- سوالات متداول (H2 + H3)
- توصیه کارشناس (H2)
- بخش خرید و قیمت (H2)
- جدول مشخصات فنی (H2)`;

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
      
      setProducts(data.products.map((p: any) => ({ ...p, status: "idle" })));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const generateForProduct = async (index: number) => {
    const product = products[index];
    if (product.status === "generating") return;

    setProducts(prev => {
      const next = [...prev];
      next[index] = { ...next[index], status: "generating" };
      return next;
    });

    try {
      const result = await generateProductSEO(product.title, structure);
      setProducts(prev => {
        const next = [...prev];
        next[index] = { ...next[index], status: "completed", result };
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

  const generateAll = async () => {
    for (let i = 0; i < products.length; i++) {
      if (products[i].status !== "completed") {
        await generateForProduct(i);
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
            new Paragraph({ text: product.result.shortDescription.replace(/<[^>]*>/g, '') }),
            new Paragraph({ text: "" }),
            new Paragraph({ text: "توضیحات اصلی:", heading: HeadingLevel.HEADING_2 }),
            ...product.result.longDescription.split("\n").map(line => {
              const cleanLine = line.replace(/<[^>]*>/g, '');
              if (line.startsWith("## ")) {
                return new Paragraph({
                  text: cleanLine.replace("## ", ""),
                  heading: HeadingLevel.HEADING_2,
                });
              }
              if (line.startsWith("### ")) {
                return new Paragraph({
                  text: cleanLine.replace("### ", ""),
                  heading: HeadingLevel.HEADING_3,
                });
              }
              return new Paragraph({ text: cleanLine });
            }),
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
    setWpStatus({ loading: true });
    try {
      const result = await testWordPressConnection(wpConfig);
      setWpStatus({ 
        loading: false, 
        success: result.success, 
        user: result.user, 
        error: result.error 
      });
    } catch (err: any) {
      setWpStatus({ loading: false, success: false, error: "خطا در برقراری ارتباط" });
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
        wpId = await findWordPressProductId(wpConfig, product.title) || undefined;
      }

      if (!wpId) throw new Error("محصول در وردپرس پیدا نشد. نام محصول باید دقیقاً یکسان باشد.");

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
          <div className="flex items-center gap-4">
            <span className="text-sm text-neutral-500 hidden sm:inline">قدرت گرفته از Gemini AI</span>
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
                  <label className="block text-[10px] font-bold text-neutral-400 uppercase mb-1">آدرس سایت</label>
                  <input
                    type="url"
                    value={wpConfig.url}
                    onChange={(e) => setWpConfig({ ...wpConfig, url: e.target.value })}
                    placeholder="https://your-site.com"
                    className="w-full px-3 py-2 bg-neutral-50 border border-neutral-200 rounded-xl text-sm outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-neutral-400 uppercase mb-1">کلید مصرف کننده (Consumer Key)</label>
                  <input
                    type="text"
                    value={wpConfig.consumerKey}
                    onChange={(e) => setWpConfig({ ...wpConfig, consumerKey: e.target.value })}
                    placeholder="ck_xxxxxxxxxxxxxxxx"
                    className="w-full px-3 py-2 bg-neutral-50 border border-neutral-200 rounded-xl text-sm outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-neutral-400 uppercase mb-1">رمز مصرف کننده (Consumer Secret)</label>
                  <input
                    type="password"
                    value={wpConfig.consumerSecret}
                    onChange={(e) => setWpConfig({ ...wpConfig, consumerSecret: e.target.value })}
                    placeholder="cs_xxxxxxxxxxxxxxxx"
                    className="w-full px-3 py-2 bg-neutral-50 border border-neutral-200 rounded-xl text-sm outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <button
                  onClick={handleTestConnection}
                  disabled={wpStatus.loading || !wpConfig.url}
                  className={cn(
                    "w-full py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2",
                    wpStatus.success 
                      ? "bg-emerald-50 text-emerald-700 border border-emerald-100" 
                      : "bg-blue-600 text-white hover:bg-blue-700"
                  )}
                >
                  {wpStatus.loading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Key className="w-3 h-3" />}
                  {wpStatus.success ? `متصل شد (${wpStatus.user})` : "بررسی اتصال (لاگین)"}
                </button>
                {wpStatus.error && (
                  <p className="text-[10px] text-red-500 font-medium">{wpStatus.error}</p>
                )}
              </div>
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
                      {product.status === "completed" && (
                        <>
                          <button
                            onClick={() => uploadToWordPress(idx)}
                            className="px-3 py-1.5 bg-blue-50 text-blue-700 rounded-lg text-xs font-bold flex items-center gap-1 hover:bg-blue-100 transition-colors"
                          >
                            <UploadCloud className="w-3.5 h-3.5" />
                            آپلود پیش‌نویس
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
                        disabled={product.status === "generating" || product.status === "uploading" || product.status === "publishing"}
                        className={cn(
                          "px-4 py-1.5 rounded-lg text-sm font-bold transition-all flex items-center gap-2",
                          ["completed", "uploaded", "published"].includes(product.status)
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-100"
                            : "bg-neutral-100 text-neutral-700 hover:bg-neutral-200"
                        )}
                      >
                        {product.status === "generating" ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : ["completed", "uploaded", "published"].includes(product.status) ? (
                          <CheckCircle2 className="w-4 h-4" />
                        ) : (
                          <FileText className="w-4 h-4" />
                        )}
                        {product.status === "generating" ? "در حال تولید..." : 
                         product.status === "uploading" ? "در حال آپلود..." :
                         ["completed", "uploaded", "published"].includes(product.status) ? "تولید مجدد" : "تولید محتوا"}
                      </button>
                    </div>
                  </div>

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
                          <span className="text-[10px] uppercase tracking-wider text-blue-400 font-bold block mb-1">توضیح کوتاه (کپی دستی توسط کاربر)</span>
                          <div className="markdown-body text-xs" dangerouslySetInnerHTML={{ __html: product.result.shortDescription }} />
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

                        <div className="max-h-[300px] overflow-y-auto pr-2 custom-scrollbar">
                          <span className="text-[10px] uppercase tracking-wider text-neutral-400 font-bold block mb-2">توضیحات اصلی (Long Description)</span>
                          <div className="markdown-body text-sm">
                            <Markdown>{product.result.longDescription}</Markdown>
                          </div>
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
