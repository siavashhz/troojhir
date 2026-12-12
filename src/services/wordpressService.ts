import { ProductContent } from "./geminiService";

export interface WordPressConfig {
  url: string;
  consumerKey: string;
  consumerSecret: string;
}

export function cleanWpConfig(config: WordPressConfig): WordPressConfig {
  let url = (config.url || "").trim().replace(/^\/+/, "");
  if (url && !url.startsWith("http://") && !url.startsWith("https://")) {
    url = "https://" + url;
  }
  url = url.replace(/\/+$/, "").replace(/\/wp-admin.*$/, "").replace(/\/wp-login.*$/, "").replace(/\/wp-json.*$/, "");

  let consumerKey = (config.consumerKey || "").trim();
  if (consumerKey && !consumerKey.startsWith("ck_")) {
    consumerKey = "ck_" + consumerKey;
  }

  let consumerSecret = (config.consumerSecret || "").trim();
  if (consumerSecret && !consumerSecret.startsWith("cs_")) {
    consumerSecret = "cs_" + consumerSecret;
  }

  return { url, consumerKey, consumerSecret };
}

export async function testWordPressConnection(config: WordPressConfig): Promise<{ success: boolean; user?: string; error?: string }> {
  try {
    const cleaned = cleanWpConfig(config);
    const response = await fetch("/api/wp/test-connection", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: cleaned }),
    });
    
    const text = await response.text();
    let data: any = {};
    try {
      data = JSON.parse(text);
    } catch {
      return { 
        success: false, 
        error: `پاسخ نامعتبر از سرور (کد وضعیت ${response.status}). لطفاً مطمئن شوید سرور در دسترس است.` 
      };
    }
    return data;
  } catch (error: any) {
    return { success: false, error: error.message || "خطای ارتباط با سرور" };
  }
}

export async function findWordPressProductId(config: WordPressConfig, productTitle: string, productUrl?: string): Promise<number | null> {
  try {
    const cleaned = cleanWpConfig(config);
    const response = await fetch("/api/wp/find-product", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: cleaned, title: productTitle, url: productUrl }),
    });

    const text = await response.text();
    let data: any = {};
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`پاسخ نامعتبر از سرور (کد ${response.status})`);
    }

    if (data.success === false || data.error) throw new Error(data.error || "محصول یافت نشد");
    return data.id;
  } catch (error) {
    console.error("Error finding product:", error);
    throw error;
  }
}

export async function updateWordPressProduct(
  config: WordPressConfig, 
  productId: number, 
  content: ProductContent,
  status: 'draft' | 'publish' = 'draft'
): Promise<boolean> {
  try {
    const cleaned = cleanWpConfig(config);
    const response = await fetch("/api/wp/update-product", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: cleaned, productId, content, status }),
    });

    const text = await response.text();
    let data: any = {};
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`پاسخ نامعتبر از سرور هنگام ذخیره (کد ${response.status})`);
    }

    if (data.success === false || data.error) throw new Error(data.error || "خطا در بروزرسانی محصول");
    return data.success;
  } catch (error) {
    console.error("Error updating product:", error);
    throw error;
  }
}
