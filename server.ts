import express from "express";
import { createServer as createViteServer } from "vite";
import * as cheerio from "cheerio";
import fetch from "node-fetch";

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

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

      const products: { title: string; url: string; imageUrl?: string }[] = [];

      // Common WordPress/WooCommerce selectors
      $(".product, .type-product").each((_, el) => {
        const titleEl = $(el).find(".woocommerce-loop-product__title, h2, h3").first();
        const linkEl = $(el).find("a").first();
        const imgEl = $(el).find("img").first();
        
        const title = titleEl.text().trim();
        const productUrl = linkEl.attr("href");
        const imageUrl = imgEl.attr("src") || imgEl.attr("data-src");

        if (title && productUrl) {
          products.push({ title, url: productUrl, imageUrl });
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

  // WordPress Proxy: Test Connection
  app.post("/api/wp/test-connection", async (req, res) => {
    const { config } = req.body;
    const baseUrl = config.url.replace(/\/$/, "").replace(/\/wp-admin.*$/, "").replace(/\/wp-login.*$/, "");
    const auth = Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString('base64');

    try {
      // For WooCommerce, we can test by listing products or getting system status
      const response = await fetch(`${baseUrl}/wp-json/wc/v3/system_status`, {
        headers: { 'Authorization': `Basic ${auth}` }
      });
      
      if (response.ok) {
        res.json({ success: true, user: "WooCommerce API" });
      } else {
        const errorData: any = await response.json();
        res.status(response.status).json({ error: errorData.message || "خطا در احراز هویت API Key. لطفاً کلیدها را چک کنید." });
      }
    } catch (error: any) {
      res.status(500).json({ error: "اتصال به سایت برقرار نشد. آدرس سایت را چک کنید." });
    }
  });

  // WordPress Proxy: Find Product
  app.post("/api/wp/find-product", async (req, res) => {
    const { config, title } = req.body;
    const baseUrl = config.url.replace(/\/$/, "").replace(/\/wp-admin.*$/, "").replace(/\/wp-login.*$/, "");
    const auth = Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString('base64');

    try {
      // Search using WooCommerce API
      const url = `${baseUrl}/wp-json/wc/v3/products?search=${encodeURIComponent(title)}`;
      const response = await fetch(url, {
        headers: { 'Authorization': `Basic ${auth}` }
      });
      
      if (response.ok) {
        const items = await response.json();
        if (Array.isArray(items) && items.length > 0) {
          // Find best match
          const match = items.find((i: any) => 
            (i.name || "").toLowerCase().includes(title.toLowerCase()) ||
            title.toLowerCase().includes((i.name || "").toLowerCase())
          );
          if (match) return res.json({ id: match.id });
          return res.json({ id: items[0].id });
        }
      }

      res.json({ id: null });
    } catch (error: any) {
      res.status(500).json({ error: error.message || "Unknown error" });
    }
  });

  // WordPress Proxy: Update Product
  app.post("/api/wp/update-product", async (req, res) => {
    const { config, productId, content, status } = req.body;
    const baseUrl = config.url.replace(/\/$/, "").replace(/\/wp-admin.*$/, "").replace(/\/wp-login.*$/, "");
    const auth = Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString('base64');

    try {
      // content here is the ProductContent object
      const productData = content; 
      
      // Update using WooCommerce API
      const url = `${baseUrl}/wp-json/wc/v3/products/${productId}`;
      const response = await fetch(url, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Basic ${auth}`
        },
        body: JSON.stringify({
          name: productData.title,
          description: productData.longDescription,
          status: status === 'publish' ? 'publish' : 'pending',
          meta_data: [
            { key: 'english_name', value: productData.englishName },
            { key: '_yoast_wpseo_metadesc', value: productData.metaDescription },
            { key: '_rank_math_description', value: productData.metaDescription }
          ]
        })
      });

      if (response.ok) {
        return res.json({ success: true });
      } else {
        const err: any = await response.json();
        res.status(response.status).json({ error: err.message || "Failed to update product" });
      }
    } catch (error: any) {
      res.status(500).json({ error: error.message || "Unknown error" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static("dist"));
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
