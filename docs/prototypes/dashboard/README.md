# w-小助手总控交互原型

浏览器打开 [index.html](index.html) 即可体验。这里的改动与正式总控、数据库和发布流程隔离。

- 直播监控可以切换指标、区间和店铺曲线。展开直播间后可以排序商品，点击热榜商品可以跳往乘方商品。
- 乘方商品总览按消耗列出前五条素材。点选素材或用上下方向键切换，右侧可查每日成交、八大人群及关联计划。窄屏点选时会打开详情窗口。
- 从乘方商品、业绩汇总或行业榜单启动采集。切换页面时保留进度，可以暂停、继续或停止。
- 在同步页预览直播小时业绩，展开差异，确认两条变更后重新预览。重复键冲突仍待核对。
- 直播、采集、脚本和飞书均使用内存示例，刷新页面会重置。导出会下载本地文件，手选排班或明细后只用本地数据计算。

在仓库中导入本地表格会按需读取已有的计算模块和 Excel 依赖。尚未安装依赖时，在仓库根目录执行 `npm ci --prefix backend --omit=dev`。示例流程不需要安装依赖。

## 商品图

[shoes.jpg](shoes.jpg) 由内置 imagegen 生成，转为 768 × 768 的 JPEG。以下为原始提示词。

> Use case: product-mockup. Create ONE square 1:1 photographic contact sheet used as a 3×3 sprite atlas of nine women's footwear catalog thumbnails. The photo is divided into a PERFECT GRID OF NINE EQUAL SQUARES, three rows and three columns. Each cell is exactly 1/3 by 1/3, edge to edge, no outer margins, no gutters, no lines or frames. Nine independent high-end clean Chinese ecommerce product photos, one PAIR of the specified footwear per cell, in exactly this reading order.
>
> Top row left: cream white fluffy indoor slippers with brown plush cat-paw details. Top center: chestnut brown chunky platform suede mini snow boots with shearling lining. Top right: glossy black bow Mary Jane ballet flats.
>
> Middle row left: cream and dusty-blue retro German trainer sneakers with laces. Middle center: soft pastel pink bunny-ear fluffy slippers. Middle right: dark chestnut brown leather penny loafers.
>
> Bottom row left: sleek black leather Chelsea ankle boots. Bottom center: butter-yellow plush duckling slippers with little orange beaks. Bottom right: soft white wool shearling platform open-back slippers.
>
> Each product pair is perfectly centered within its own tile, filling 85% of the tile, fully visible with a slim safety margin on all sides. Stylish dynamic three-quarter angle showing toes, textures and side profile. Soft contact shadows, premium editorial studio lighting, tactile realistic materials. Each tile has a slightly different pale neutral seamless background (light warm beige, oyster, light gray), sufficient contrast with its shoes. The background of each tile goes all the way to its edges. No props, people, body parts, text, branding, logos, letters, numbers, prices, watermarks, labels, ribbons outside the products, or borders.
