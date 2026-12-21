<?php
/*
Plugin Name: دستیار هوشمند تولید محتوای سئو تیروژ (Tirooj AI SEO Assistant)
Plugin URI: https://tiroojh.com
Description: یک افزونه سبک و پیشرفته برای تولید محتوای سئو محصولات ووکامرس با استفاده از هوش مصنوعی قدرتمند Gemini.
Version: 2.2
Author: تیروژ
Author URI: https://tiroojh.com
License: GPLv2 or later
Text Domain: tirooj-ai-seo
*/

if ( ! defined( 'ABSPATH' ) ) {
    exit; // Exit if accessed directly.
}

// 1. Add admin menu page
add_action( 'admin_menu', 'tirooj_ai_seo_register_menu' );
function tirooj_ai_seo_register_menu() {
    add_menu_page(
        'تولید محتوای تیروژ',
        'تولید محتوای هوش مصنوعی',
        'manage_options',
        'tirooj-ai-seo',
        'tirooj_ai_seo_render_admin_page',
        'dashicons-translation',
        58
    );
}

// 2. Register REST API routes for AJAX without CORS issues
add_action( 'rest_api_init', 'tirooj_ai_seo_register_rest_routes' );
function tirooj_ai_seo_register_rest_routes() {
    register_rest_route( 'tirooj-seo/v1', '/categories', array(
        'methods'             => 'GET',
        'callback'            => 'tirooj_ai_seo_get_categories',
        'permission_callback' => function() { return current_user_can( 'manage_options' ); }
    ));
    register_rest_route( 'tirooj-seo/v1', '/products', array(
        'methods'             => 'GET',
        'callback'            => 'tirooj_ai_seo_get_products',
        'permission_callback' => function() { return current_user_can( 'manage_options' ); }
    ));
    register_rest_route( 'tirooj-seo/v1', '/generate', array(
        'methods'             => 'POST',
        'callback'            => 'tirooj_ai_seo_generate_content',
        'permission_callback' => function() { return current_user_can( 'manage_options' ); }
    ));
    register_rest_route( 'tirooj-seo/v1', '/save-draft', array(
        'methods'             => 'POST',
        'callback'            => 'tirooj_ai_seo_save_draft',
        'permission_callback' => function() { return current_user_can( 'manage_options' ); }
    ));
    register_rest_route( 'tirooj-seo/v1', '/publish', array(
        'methods'             => 'POST',
        'callback'            => 'tirooj_ai_seo_publish_product',
        'permission_callback' => function() { return current_user_can( 'manage_options' ); }
    ));
    register_rest_route( 'tirooj-seo/v1', '/save-settings', array(
        'methods'             => 'POST',
        'callback'            => 'tirooj_ai_seo_save_settings',
        'permission_callback' => function() { return current_user_can( 'manage_options' ); }
    ));
}

// 3. REST Callbacks
function tirooj_ai_seo_get_categories() {
    $terms = get_terms( array(
        'taxonomy'   => 'product_cat',
        'hide_empty' => false,
    ) );
    return rest_ensure_response( $terms );
}

function tirooj_ai_seo_get_products( $request ) {
    $cat_id = $request->get_param('cat_id');
    $args = array(
        'post_type'      => 'product',
        'posts_per_page' => -1,
        'post_status'    => array('publish', 'draft'),
    );
    if (!empty($cat_id)) {
        $args['tax_query'] = array(
            array(
                'taxonomy' => 'product_cat',
                'field'    => 'term_id',
                'terms'    => $cat_id,
            )
        );
    }
    $query = new WP_Query( $args );
    $products = array();
    
    if ( $query->have_posts() ) {
        while ( $query->have_posts() ) {
            $query->the_post();
            $id = get_the_ID();
            $products[] = array(
                'id'       => $id,
                'title'    => get_the_title(),
                'status'   => get_post_status(),
                'imageUrl' => get_the_post_thumbnail_url($id, 'medium') ?: ''
            );
        }
        wp_reset_postdata();
    }
    return rest_ensure_response( $products );
}

function tirooj_ai_seo_generate_content( $request ) {
    $params = $request->get_json_params();
    $title = $params['title'];
    $structure = $params['structure'];
    $api_key = get_option( 'tirooj_gemini_api_key' );

    if ( empty( $api_key ) ) {
        return new WP_Error( 'no_api_key', 'لطفاً کلید API جمینی را در بخش تنظیمات وارد کنید.', array( 'status' => 400 ) );
    }

    // Step 1: Prompt Builder
    $prompt = "
    You are a professional SEO content writer for an e-commerce website named \"Tiroojh\" (تیروژ).
    
    PRODUCT TITLE: \"{$title}\"
    
    " . (!empty($structure) ? "CUSTOM STRUCTURE TO FOLLOW:\n{$structure}" : "") . "

    INSTRUCTIONS:
    1. Language: Persian (Farsi).
    2. Long Description: Minimum 600 words, highly detailed, persuasive. Use H2/H3 headings with ✅ emoji.
    3. Short Description: Focus on key features, technical details, and \"Why buy this?\". Use bullet points.
    4. Formatting: Use HTML tags for formatting (like <strong>, <ul>, <li>) in descriptions.
    5. SEO & Keywords: 
       - Naturally integrate keywords.
       - **CRITICAL: Bold ONLY the main and secondary keywords using <strong> tag.**
    6. Internal Linking: DO NOT generate any internal links.
    7. Image: Include an HTML <img> tag at the beginning of the long description using a placeholder format or leave it clean.
    8. Writing Style: 
       - **CRITICAL: DO NOT use half-spaces (نیم‌فاصله) at all.** Use regular spaces.
    9. Meta Description: Compelling, under 160 characters.
    10. English Name: Provide the accurate English name of the product.

    Return the result ONLY in a clean, parseable JSON format matching this schema:
    {
       \"title\": \"The SEO Persian Name\",
       \"englishName\": \"English Name\",
       \"shortDescription\": \"Short HTML content list to be copied by user\",
       \"longDescription\": \"Long SEO product description text\",
       \"metaDescription\": \"Compelling meta desc code for yoast\",
       \"mainKeywords\": [\"k1\", \"k2\"],
       \"secondaryKeywords\": [\"sk1\", \"sk2\"]
    }
    ";

    $response = wp_remote_post( 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=' . $api_key, array(
        'headers' => array( 'Content-Type' => 'application/json' ),
        'body'    => json_encode( array(
            'contents' => array(
                array(
                    'parts' => array(
                        array( 'text' => $prompt )
                    )
                )
            ),
            'generationConfig' => array(
                'responseMimeType' => 'application/json'
            )
        ) ),
        'timeout' => 45
    ) );

    if ( is_wp_error( $response ) ) {
        return $response;
    }

    $body = wp_remote_retrieve_body( $response );
    $data = json_decode( $body, true );

    if (isset($data['error'])) {
        return new WP_Error('gemini_error', $data['error']['message'], array('status' => 400));
    }

    $raw_text = $data['candidates'][0]['content']['parts'][0]['text'];
    return rest_ensure_response( json_decode($raw_text, true) );
}

function tirooj_ai_seo_allowed_html() {
    $allowed = wp_kses_allowed_html( 'post' );
    $svg_common = array(
        'fill'            => true,
        'stroke'          => true,
        'stroke-width'    => true,
        'stroke-linecap'  => true,
        'stroke-linejoin' => true,
        'opacity'         => true,
    );
    $allowed['svg'] = array_merge(
        $svg_common,
        array(
            'xmlns'   => true,
            'width'   => true,
            'height'  => true,
            'viewbox' => true,
            'style'   => true,
            'class'   => true,
        )
    );
    $allowed['path']     = array_merge( $svg_common, array( 'd' => true ) );
    $allowed['circle']   = array_merge( $svg_common, array( 'cx' => true, 'cy' => true, 'r' => true ) );
    $allowed['rect']     = array_merge( $svg_common, array( 'x' => true, 'y' => true, 'width' => true, 'height' => true, 'rx' => true, 'ry' => true ) );
    $allowed['line']     = array_merge( $svg_common, array( 'x1' => true, 'y1' => true, 'x2' => true, 'y2' => true ) );
    $allowed['polyline'] = array_merge( $svg_common, array( 'points' => true ) );
    $allowed['polygon']  = array_merge( $svg_common, array( 'points' => true ) );
    $allowed['g']        = $svg_common;
    return $allowed;
}

function tirooj_ai_seo_save_draft( $request ) {
    $params = $request->get_json_params();
    $product_id = $params['productId'];
    $content = $params['content'];
    $allowed_html = tirooj_ai_seo_allowed_html();

    // Update product title, long description (preserving inline SVG icons), and short description
    $post_data = array(
        'ID'           => $product_id,
        'post_title'   => sanitize_text_field( $content['title'] ),
        'post_content' => wp_kses( $content['longDescription'], $allowed_html ),
        'post_excerpt' => wp_kses( $content['shortDescription'] ?? '', $allowed_html ),
        'post_status'  => 'draft' // Save as draft / pending
    );
    wp_update_post( $post_data );

    // Update Custom Field: English Name
    update_post_meta( $product_id, 'english_name', sanitize_text_field( $content['englishName'] ) );

    // Update Yoast and Rank Math SEO description
    update_post_meta( $product_id, '_yoast_wpseo_metadesc', sanitize_text_field( $content['metaDescription'] ) );
    update_post_meta( $product_id, '_rank_math_description', sanitize_text_field( $content['metaDescription'] ) );

    return rest_ensure_response( array( 'success' => true ) );
}

function tirooj_ai_seo_publish_product( $request ) {
    $params = $request->get_json_params();
    $product_id = $params['productId'];

    wp_update_post( array(
        'ID'          => $product_id,
        'post_status' => 'publish'
    ) );

    return rest_ensure_response( array( 'success' => true ) );
}

function tirooj_ai_seo_save_settings( $request ) {
    $params = $request->get_json_params();
    update_option( 'tirooj_gemini_api_key', sanitize_text_field( $params['apiKey'] ) );
    if (isset($params['template'])) {
        update_option( 'tirooj_seo_structure_template', wp_kses_post( $params['template'] ) );
    }
    return rest_ensure_response( array( 'success' => true ) );
}

// 4. Admin interface page layout
function tirooj_ai_seo_render_admin_page() {
    $api_key = get_option( 'tirooj_gemini_api_key', '' );
    $default_template = get_option( 'tirooj_seo_structure_template', '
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
' );
    ?>
    <div class="wrap" style="direction: rtl;">
        <!-- Tailwind CSS -->
        <script src="https://cdn.tailwindcss.com"></script>
        
        <div class="max-w-6xl mx-auto py-10 px-4 bg-neutral-50 rounded-2xl border border-neutral-200 mt-5 shadow-sm font-sans">
            <header className="flex items-center justify-between border-b pb-5 mb-8">
                <div class="flex items-center gap-3">
                    <span class="text-3xl">✨</span>
                    <div>
                        <h1 class="text-2xl font-black text-neutral-900 m-0">پنل مستقل تولید محتوای سئو تیروژ (Tirooj AI)</h1>
                        <p class="text-xs text-neutral-500 mt-1">تولید محتوای هوشمند برای ووکامرس بر اساس آخرین نسخه هوش مصنوعی Gemini 2.5</p>
                    </div>
                </div>
            </header>

            <div class="grid grid-cols-1 lg:grid-cols-3 gap-8 text-right">
                <!-- Sidebar -->
                <div class="space-y-6">
                    <div class="bg-white p-6 rounded-xl border border-neutral-200 shadow-sm">
                        <h3 class="font-bold text-neutral-800 border-b pb-2 mb-4 flex items-center gap-2">🔑 تنظیمات API</h3>
                        <div class="space-y-3">
                            <div>
                                <label class="block text-xs font-bold text-neutral-500 mb-1">کلید API گوگل (Gemini API Key)</label>
                                <input type="password" id="tirooj-api-key" value="<?php echo esc_attr($api_key); ?>" placeholder="AIzaSy..." class="w-full px-3 py-2 border rounded-lg text-sm" />
                            </div>
                            <button id="btn-save-settings" class="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold transition">ذخیره تنظیمات</button>
                            <span id="settings-status" class="block text-[11px] text-green-600 font-bold text-center mt-1"></span>
                        </div>
                    </div>

                    <div class="bg-white p-6 rounded-xl border border-neutral-200 shadow-sm">
                        <h3 class="font-bold text-neutral-800 border-b pb-2 mb-4">📂 قالب محتوای سفارشی</h3>
                        <textarea id="tirooj-template" class="w-full p-2 border rounded-lg text-xs font-mono h-40 resize-none"><?php echo esc_textarea($default_template); ?></textarea>
                    </div>

                    <div class="bg-white p-6 rounded-xl border border-neutral-200 shadow-sm">
                        <h3 class="font-bold text-neutral-800 border-b pb-2 mb-4">🏷️ فیلتر دسته‌بندی</h3>
                        <select id="tirooj-cat-select" class="w-full p-2 border rounded-lg text-sm bg-neutral-50">
                            <option value="">در حال دریافت دسته‌بندی‌ها...</option>
                        </select>
                        <button id="btn-load-products" class="w-full mt-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition">نمایش محصولات و دسته‌ها</button>
                    </div>
                </div>

                <!-- Products list and Preview -->
                <div class="lg:col-span-2 space-y-6">
                    <div id="product-list-container" class="space-y-4">
                        <div class="text-center py-10 text-neutral-400">
                            <p>لطفاً ابتدا دسته‌بندی را انتخاب و دکمه نمایش محصولات را کلیک کنید.</p>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <script>
            document.addEventListener('DOMContentLoaded', function() {
                const nonce = '<?php echo wp_create_nonce("wp_rest"); ?>';
                
                // Fetch Categories
                fetch('/wp-json/tirooj-seo/v1/categories', {
                    headers: { 'X-WP-Nonce': nonce }
                })
                .then(r => r.json())
                .then(cats => {
                    const select = document.getElementById('tirooj-cat-select');
                    select.innerHTML = '<option value="">تمام دسته‌بندی‌ها</option>';
                    cats.forEach(c => {
                        select.innerHTML += `<option value="${c.term_id}">${c.name} (${c.count})</option>`;
                    });
                });

                // Save Settings
                document.getElementById('btn-save-settings').addEventListener('click', function() {
                    const apiKey = document.getElementById('tirooj-api-key').value;
                    const template = document.getElementById('tirooj-template').value;
                    const status = document.getElementById('settings-status');
                    
                    fetch('/wp-json/tirooj-seo/v1/save-settings', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'X-WP-Nonce': nonce
                        },
                        body: JSON.stringify({ apiKey, template })
                    }).then(() => {
                        status.innerText = "تنظیمات با موفقیت ذخیره شد.";
                        setTimeout(() => status.innerText = "", 3000);
                    });
                });

                // Load Products
                document.getElementById('btn-load-products').addEventListener('click', function() {
                    const catId = document.getElementById('tirooj-cat-select').value;
                    const container = document.getElementById('product-list-container');
                    container.innerHTML = '<div class="text-center py-10 text-emerald-600 font-bold">درحال نمایش محصولات...</div>';

                    fetch(`/wp-json/tirooj-seo/v1/products?cat_id=${catId}`, {
                        headers: { 'X-WP-Nonce': nonce }
                    })
                    .then(r => r.json())
                    .then(products => {
                        if (products.length === 0) {
                            container.innerHTML = '<div class="text-center py-10">هیچ محصولی در این دسته پیدا نشد.</div>';
                            return;
                        }
                        container.innerHTML = '';
                        products.forEach((p, idx) => {
                            container.innerHTML += `
                                <div class="bg-white p-5 rounded-xl border border-neutral-200 shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                                    <div class="flex items-center gap-3">
                                        ${p.imageUrl ? `<img src="${p.imageUrl}" class="w-12 h-12 object-cover rounded-lg" />` : '<div class="w-12 h-12 bg-neutral-100 rounded-lg flex items-center justify-center">📦</div>'}
                                        <div>
                                            <h4 class="font-bold text-neutral-800 m-0">${p.title}</h4>
                                            <span class="text-[10px] bg-neutral-100 text-neutral-600 px-2 py-0.5 rounded-full">وضعیت: ${p.status === 'publish' ? 'منتشر شده' : 'پیش‌نویس'}</span>
                                        </div>
                                    </div>
                                    <div class="flex items-center gap-2">
                                        <button onclick="generateSEO('${p.title}', ${p.id}, ${idx})" id="gen-btn-${idx}" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition">🔥 تولید محتوا</button>
                                        <div id="wp-action-group-${idx}" class="hidden flex items-center gap-2">
                                            <button onclick="saveAsDraft(${p.id}, ${idx})" class="px-3 py-1.5 bg-blue-50 text-blue-700 hover:bg-blue-100 rounded-lg text-xs font-bold">ذخیره پیش‌نویس</button>
                                            <button onclick="publishProduct(${p.id}, ${idx})" id="pub-btn-${idx}" class="px-3 py-1.5 bg-emerald-100 text-emerald-800 hover:bg-emerald-200 rounded-lg text-xs font-bold">انتشار نهایی</button>
                                        </div>
                                    </div>
                                </div>
                                <div id="pre-box-${idx}" class="hidden mt-2 p-5 bg-neutral-100 border rounded-xl max-h-96 overflow-y-auto"></div>
                            `;
                        });
                    });
                });
            });

            // Global Actions
            let generatedContent = {};

            window.generateSEO = function(title, productId, idx) {
                const btn = document.getElementById(`gen-btn-${idx}`);
                const structure = document.getElementById('tirooj-template').value;
                const nonce = '<?php echo wp_create_nonce("wp_rest"); ?>';
                
                btn.disabled = true;
                btn.innerText = "در حال تولید...";

                fetch('/wp-json/tirooj-seo/v1/generate', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-WP-Nonce': nonce
                    },
                    body: JSON.stringify({ title, structure })
                })
                .then(r => r.json())
                .then(res => {
                    btn.disabled = false;
                    btn.innerText = "تولید مجدد";
                    
                    if (res.code) {
                        alert("خطا: " + res.message);
                        return;
                    }

                    generatedContent[idx] = res;
                    const preBox = document.getElementById(`pre-box-${idx}`);
                    preBox.classList.remove('hidden');
                    document.getElementById(`wp-action-group-${idx}`).classList.remove('hidden');

                    preBox.innerHTML = `
                        <div class="space-y-4 text-sm text-right">
                            <p class="font-bold text-neutral-800 text-base">🟢 نام انگلیسی: <span class="font-mono text-blue-600">${res.englishName}</span></p>
                            <div class="p-3 bg-blue-50 rounded-lg">
                                <p class="font-bold mb-1">📝 توضیح کوتاه (کپی دستی):</p>
                                <div class="text-xs text-neutral-600">${res.shortDescription}</div>
                            </div>
                            <div class="p-3 bg-neutral-50 rounded-lg">
                                <p class="font-bold mb-1">🔍 کلمات کلیدی اصلی:</p>
                                <p class="text-xs text-neutral-600 font-bold">${res.mainKeywords.join(' - ')}</p>
                            </div>
                            <div>
                                <p class="font-bold mb-1">📃 متن اصلی تولید شده (Long Description):</p>
                                <div class="p-3 bg-white border rounded-lg text-xs leading-relaxed max-h-40 overflow-y-auto">${res.longDescription}</div>
                            </div>
                            <div class="p-3 bg-yellow-50 rounded-lg">
                                <p class="font-bold mb-1">🔗 متا دیسکریپشن (SEO):</p>
                                <p class="text-xs text-neutral-600 italic font-mono">${res.metaDescription}</p>
                            </div>
                        </div>
                    `;
                })
                .catch(() => {
                    btn.disabled = false;
                    btn.innerText = "خطا در تولید";
                });
            };

            window.saveAsDraft = function(productId, idx) {
                const nonce = '<?php echo wp_create_nonce("wp_rest"); ?>';
                const content = generatedContent[idx];

                fetch('/wp-json/tirooj-seo/v1/save-draft', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-WP-Nonce': nonce
                    },
                    body: JSON.stringify({ productId, content })
                })
                .then(() => {
                    alert("محتوا با موفقیت به عنوان پیش‌نویس در برگه محصول ووکامرس ذخیره شد.");
                });
            };

            window.publishProduct = function(productId, idx) {
                const nonce = '<?php echo wp_create_nonce("wp_rest"); ?>';
                const pubBtn = document.getElementById(`pub-btn-${idx}`);
                pubBtn.disabled = true;

                fetch('/wp-json/tirooj-seo/v1/publish', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-WP-Nonce': nonce
                    },
                    body: JSON.stringify({ productId })
                })
                .then(() => {
                    pubBtn.innerText = "منتشر شد";
                    pubBtn.classList.remove('bg-emerald-100', 'text-emerald-800');
                    pubBtn.classList.add('bg-neutral-200', 'text-neutral-500');
                    alert("محصول با موفقیت در سایت منتشر شد!");
                });
            };
        </script>
    </div>
    <?php
}
