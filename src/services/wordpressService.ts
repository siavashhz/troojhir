import { ProductContent } from "./geminiService";

export interface WordPressConfig {
  url: string;
  consumerKey: string;
  consumerSecret: string;
}

export async function testWordPressConnection(config: WordPressConfig): Promise<{ success: boolean; user?: string; error?: string }> {
  try {
    const response = await fetch("/api/wp/test-connection", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config }),
    });
    const data = await response.json();
    return data;
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function findWordPressProductId(config: WordPressConfig, productTitle: string): Promise<number | null> {
  try {
    const response = await fetch("/api/wp/find-product", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config, title: productTitle }),
    });
    const data = await response.json();
    if (data.error) throw new Error(data.error);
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
    const response = await fetch("/api/wp/update-product", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config, productId, content, status }),
    });
    const data = await response.json();
    if (data.error) throw new Error(data.error);
    return data.success;
  } catch (error) {
    console.error("Error updating product:", error);
    throw error;
  }
}
