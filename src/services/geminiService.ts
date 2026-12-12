export interface ProductContent {
  title: string;
  englishName: string;
  shortDescription: string;
  longDescription: string;
  metaDescription: string;
  mainKeywords: string[];
  secondaryKeywords: string[];
}

export class SEOGenerationError extends Error {
  isDailyQuota?: boolean;
  isAuthError?: boolean;
  retryAfterSec?: number;

  constructor(
    message: string,
    options?: { isDailyQuota?: boolean; isAuthError?: boolean; retryAfterSec?: number }
  ) {
    super(message);
    this.name = "SEOGenerationError";
    this.isDailyQuota = options?.isDailyQuota;
    this.isAuthError = options?.isAuthError;
    this.retryAfterSec = options?.retryAfterSec;
  }
}

export async function generateProductSEO(
  productTitle: string,
  customStructure?: string
): Promise<ProductContent> {
  const maxRateLimitRetries = 2;

  for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
    const response = await fetch("/api/gemini/generate-seo", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ productTitle, customStructure }),
    });

    let result: any = null;
    const text = await response.text();
    try {
      result = JSON.parse(text);
    } catch {
      if (!response.ok) {
        throw new SEOGenerationError(`خطای ارتباط با سرور هوش مصنوعی (کد ${response.status})`);
      }
      throw new SEOGenerationError("خطا در پردازش پاسخ هوش مصنوعی. لطفاً دوباره امتحان کنید.");
    }

    // Automatically wait and retry when hitting a temporary per-minute rate limit
    if (response.status === 429 && !result?.isDailyQuota && attempt < maxRateLimitRetries) {
      const waitSec = Math.min(Math.max(Number(result?.retryAfterSec) || 20, 5), 45);
      await new Promise((resolve) => setTimeout(resolve, waitSec * 1000));
      continue;
    }

    if (!response.ok || result?.success === false) {
      throw new SEOGenerationError(
        result?.error || `خطا در دریافت پاسخ از هوش مصنوعی (کد ${response.status})`,
        {
          isDailyQuota: Boolean(result?.isDailyQuota),
          isAuthError: Boolean(result?.isAuthError),
          retryAfterSec: result?.retryAfterSec,
        }
      );
    }

    if (!result?.data) {
      throw new SEOGenerationError("داده‌های تولید شده ناقص بودند. لطفاً دوباره امتحان کنید.");
    }

    return result.data as ProductContent;
  }

  throw new SEOGenerationError("محدودیت تعداد درخواست در دقیقه فعال است. لطفاً کمی بعد دوباره تلاش کنید.");
}
