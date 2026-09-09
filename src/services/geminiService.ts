import { GoogleGenAI, Type } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || "" });

export interface ProductContent {
  title: string;
  englishName: string;
  shortDescription: string;
  longDescription: string;
  metaDescription: string;
  mainKeywords: string[];
  secondaryKeywords: string[];
}

export async function generateProductSEO(
  productTitle: string,
  customStructure?: string
): Promise<ProductContent> {
  const model = "gemini-3-flash-preview";

  const prompt = `
    You are a professional SEO content writer for an e-commerce website named "Tiroojh" (تیروژ).
    
    PRODUCT TITLE: "${productTitle}"
    
    ${customStructure ? `CUSTOM STRUCTURE TO FOLLOW:\n${customStructure}` : ""}

    INSTRUCTIONS:
    1. Language: Persian (Farsi).
    2. Long Description: Minimum 600 words, highly detailed, persuasive. Use H2/H3 headings with ✅ emoji.
    3. Short Description: Focus on key features, technical details, and "Why buy this?". Use bullet points.
    4. Formatting: Use HTML tags for formatting (like <strong>, <ul>, <li>) in descriptions.
    5. SEO & Keywords: 
       - Naturally integrate keywords.
       - **CRITICAL: Bold ONLY the main and secondary keywords using <strong> tag.**
    6. Image: Include an HTML <img> tag at the beginning of the long description.
    7. Writing Style: 
       - **CRITICAL: DO NOT use half-spaces (نیم‌فاصله) at all.** Use regular spaces.
    8. Meta Description: Compelling, under 160 characters.
    9. English Name: Provide the accurate English name of the product.

    Return the result in JSON format matching the schema provided.
  `;

  const response = await ai.models.generateContent({
    model,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: "The SEO-optimized Persian title of the product" },
          englishName: { type: Type.STRING, description: "The English name of the product" },
          shortDescription: { type: Type.STRING, description: "Features and technical details (HTML format)" },
          longDescription: { type: Type.STRING, description: "The main long description (HTML format)" },
          metaDescription: { type: Type.STRING, description: "SEO meta description" },
          mainKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
          secondaryKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ["title", "englishName", "shortDescription", "longDescription", "metaDescription", "mainKeywords", "secondaryKeywords"]
      },
    },
  });

  return JSON.parse(response.text || "{}");
}
