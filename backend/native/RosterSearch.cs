// 改编自 PushCenter 的排班下载组件，授权见 LICENSE-PushCenter.txt。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Accessibility;

static partial class ReadRoster {
    const string Documents = "文档";
    const string MissingRoster = "钉钉没有显示唯一的《全新直播间排班表.xlsx》，请检查文档权限或手动导入。";

    static bool RosterFile(string text) {
        return String.Equals(text, Title + ".xlsx", StringComparison.OrdinalIgnoreCase);
    }

    static bool OcrFile(string text) {
        return Regex.IsMatch(text, @"\A" + Title + @"[.。\u00b7]xlsx\z", RegexOptions.IgnoreCase);
    }

    static Point? UniqueResult(IEnumerable<Label> labels) {
        var matches = labels.Where(label => OcrFile(label.Text)).ToArray();
        if (matches.Length > 1) throw new InvalidOperationException("发现多份同名排班表，请核对后重试。");
        return matches.Length == 1 ? (Point?)matches[0].Center : null;
    }

    sealed class DocumentWord {
        public readonly string Text;
        public readonly Rectangle Bounds;
        public readonly bool Visible;

        public DocumentWord(string text, Rectangle bounds, bool visible) {
            Text = text;
            Bounds = bounds;
            Visible = visible && bounds.Width > 0 && bounds.Height > 0;
        }
    }

    static Point? DocumentResult(DocumentWord[] words, Rectangle panel, double dpi) {
        var results = new List<Label>();
        foreach (var word in words.Where(item => item.Text == Title || RosterFile(item.Text))) {
            var rect = word.Bounds;
            var row = words.Where(item => item != word && Math.Abs(item.Bounds.Top - rect.Top) <= 4 * dpi).ToArray();
            // 搜索高亮可能把标题和扩展名拆开。只拼接紧邻的扩展名，不能漏掉前后缀。
            DocumentWord suffix = null;
            if (word.Text == Title) {
                var next = row.Where(item => item.Bounds.Left >= rect.Right - 1 &&
                    item.Bounds.Left - rect.Right <= 4 * dpi && RosterFile(Title + item.Text)).ToArray();
                if (next.Length > 1) throw new InvalidOperationException(MissingRoster);
                if (next.Length == 0) continue;
                suffix = next[0];
            }
            int right = suffix == null ? rect.Right : suffix.Bounds.Right;
            if (row.Any(item => item != suffix && item.Bounds.Right >= rect.Left - 2 * dpi &&
                item.Bounds.Left <= right + 2 * dpi)) continue;
            if (!word.Visible || !panel.Contains(rect) || (suffix != null && (!suffix.Visible || !panel.Contains(suffix.Bounds))))
                throw new InvalidOperationException("排班表搜索结果不可见，已停止。");
            results.Add(new Label { Text=Title + ".xlsx", Center=new Point(rect.Left + rect.Width / 2, rect.Top + rect.Height / 2) });
        }
        return UniqueResult(results);
    }

    sealed class RosterMatch {
        Point? previous;
        long since;
        string initial;
        bool querySeen, nativeResults;

        public bool NeedsInput(string query) {
            if ((query != "" && query != Title) || (initial != null && initial != query))
                throw new InvalidOperationException("钉钉搜索关键词已变化，已停止。");
            initial = query;
            querySeen = query == Title;
            return !querySeen;
        }

        public Point? ReadResult(DocumentWord[] words, Rectangle panel, double dpi, Func<Point?> image) {
            if (words.Length > 0) nativeResults = true;
            if (querySeen && !nativeResults && image != null) return image();
            return DocumentResult(words, panel, dpi);
        }

        public void Invalidate() { previous = null; }

        public Point? Observe(string section, string query, Func<Point?> read, long elapsedMs) {
            if (section == Documents && query == "" && !querySeen && elapsedMs < 650) return null;
            if (section != Documents || query != Title)
                throw new InvalidOperationException("钉钉搜索分类或关键词已变化，已停止。");
            querySeen = true;
            var current = read();
            if (current != previous) { previous = current; since = elapsedMs; }
            return elapsedMs >= 650 && elapsedMs - since >= 160 ? current : null;
        }
    }

    sealed class IncompleteSearchTree : Exception {}

    // Chromium 切页或刷新结果时可能销毁正在读取的辅助功能树。只重读，写操作都在轮询外。
    static bool WaitForSearchRead(RosterMatch match, Func<bool> read, int timeout, int poll, bool initialProbe = false) {
        bool interrupted = false, matched = false;
        bool ready = WaitForState(() => {
            try { matched = read(); return matched; }
            catch (COMException) {}
            catch (InvalidCastException) {}
            catch (IncompleteSearchTree) {}
            match.Invalidate();
            interrupted = true;
            return false;
        }, timeout, poll);
        if (!ready && ((interrupted && !initialProbe) || matched))
            throw new InvalidOperationException("钉钉搜索界面未能稳定，已停止。");
        return ready;
    }

    // 全局搜索是独立的 Qt 浮层。只从其 Chromium 客户区取 MSAA 树，不遍历主窗口。
    sealed class SearchView {
        [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr data);
        [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
        [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr w, uint id,
            ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out object value);
        [DllImport("oleacc.dll")] static extern int AccessibleChildren(IAccessible parent, int start, int count,
            [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 2)] object[] children, out int read);

        const int Tab = 37, StaticText = 41, Edit = 42;
        const int Unavailable = 1, Selected = 2, ReadOnly = 64, Invisible = 0x8000, Offscreen = 0x10000, Focusable = 0x100000;
        const string Changed = "钉钉搜索控件已变化，已停止。";
        static readonly string[] Required = { "综合", "联系人", "群组", "聊天记录", "文档" };
        readonly Dictionary<string, IAccessible> tabs = new Dictionary<string, IAccessible>();
        readonly List<Tuple<IAccessible, int>> labels = new List<Tuple<IAccessible, int>>();
        readonly IntPtr panel, renderer;
        readonly Rectangle bounds;
        readonly double dpi;
        int visited;
        IAccessible edit;
        string section;

        static IntPtr Renderer(IntPtr panel) {
            Check(panel);
            if (panel == main || Pid(panel) != mainPid || !IsWindowVisible(panel) || !IsWindowEnabled(panel))
                throw new InvalidOperationException("未能确认钉钉搜索浮层，已停止。");
            var windows = new List<IntPtr>();
            EnumChildWindows(panel, (child, _) => {
                if (IsWindowVisible(child)) {
                    var text = new StringBuilder(128);
                    GetClassName(child, text, text.Capacity);
                    if (text.ToString() == "Chrome_RenderWidgetHostHWND") windows.Add(child);
                }
                return true;
            }, IntPtr.Zero);
            if (windows.Count > 1 || (windows.Count == 1 && Pid(windows[0]) != mainPid))
                throw new InvalidOperationException("无法唯一确认钉钉搜索窗口，已停止。");
            return windows.SingleOrDefault();
        }

        static Rectangle Location(IAccessible node, int id) {
            int x, y, width, height;
            node.accLocation(out x, out y, out width, out height, id);
            return new Rectangle(x, y, width, height);
        }

        static int Number(object value) {
            if (!(value is int)) throw new IncompleteSearchTree();
            return (int)value;
        }

        static bool Usable(IAccessible node, int role) {
            int state = Number(node.get_accState(0));
            return Number(node.get_accRole(0)) == role && (state & (Unavailable | Invisible | Offscreen)) == 0 &&
                (role != Edit || (state & (Focusable | ReadOnly)) == Focusable);
        }

        SearchView(IntPtr panel, IntPtr renderer) {
            this.panel = panel;
            this.renderer = renderer;
            Rect rect;
            dpi = GetDpiForWindow(panel) / 96.0;
            if (dpi <= 0 || !GetWindowRect(panel, out rect)) throw new InvalidOperationException(Changed);
            bounds = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
        }

        void Walk(IAccessible node, int id, int depth, bool results) {
            // 不截断列表后再判断唯一性。子项缺失时重新读取整棵树。
            if (++visited > 1100 || depth > 46) throw new InvalidOperationException(Changed);
            int role = Number(node.get_accRole(id));
            if (role == Edit) {
                // 分类页还会出现筛选框，主搜索框在客户端第 4 层，且横跨浮层上方。
                if (id == 0 && depth == 4 && Location(node, 0).Width > 200 * dpi) {
                    if (edit != null || !Usable(node, Edit)) throw new InvalidOperationException("无法唯一确认钉钉搜索框，已停止。");
                    edit = node;
                }
                return;
            }
            if (role == Tab) {
                if (id != 0) return;
                string name = node.get_accName(0);
                if (Required.Contains(name)) {
                    if (tabs.ContainsKey(name)) throw new InvalidOperationException(Changed);
                    tabs.Add(name, node);
                }
                if ((Number(node.get_accState(0)) & Selected) != 0) {
                    if (section != null || !Required.Contains(name)) throw new InvalidOperationException(Changed);
                    section = name;
                }
                return;
            }
            if (role == StaticText) {
                // 先记录引用。只在核对到目标分类和搜索词后读取结果文字。
                if (results) labels.Add(Tuple.Create(node, id));
                return;
            }
            if (id != 0) return;
            int count = node.accChildCount;
            if (count == 0) return;
            if (count < 0 || count > 160) throw new InvalidOperationException(Changed);
            int read;
            var children = new object[count];
            if (AccessibleChildren(node, 0, count, children, out read) < 0 || read != count)
                throw new IncompleteSearchTree();
            foreach (var child in children) {
                if (child is IAccessible) Walk((IAccessible)child, 0, depth + 1, results);
                else if (child is int && (int)child > 0) Walk(node, (int)child, depth + 1, results);
                else throw new IncompleteSearchTree();
            }
        }

        static SearchView Read(IntPtr panel, IntPtr expected, bool results, RosterMatch probe = null) {
            var host = Renderer(panel);
            if (expected != IntPtr.Zero && host != expected) throw new InvalidOperationException(Changed);
            if (host == IntPtr.Zero) return null;
            var iid = typeof(IAccessible).GUID;
            object root;
            if (AccessibleObjectFromWindow(host, 0xfffffffc, ref iid, out root) != 0 || !(root is IAccessible)) {
                if (expected == IntPtr.Zero) return null;
                throw new IncompleteSearchTree();
            }
            var view = new SearchView(panel, host);
            view.Walk((IAccessible)root, 0, 0, results);
            if (probe != null && view.edit != null) probe.NeedsInput(view.edit.get_accValue(0) ?? "");
            if (view.tabs.Count != Required.Length || view.edit == null || view.section == null)
                throw new IncompleteSearchTree();
            return view;
        }

        string Verify(string query, Rectangle target) {
            var active = tabs[section];
            if (!Usable(active, Tab) || active.get_accName(0) != section ||
                (Number(active.get_accState(0)) & Selected) == 0 || !Usable(edit, Edit) ||
                Location(edit, 0).Top >= Location(active, 0).Top)
                throw new InvalidOperationException(Changed);
            var hit = WindowFromPoint(new Point(target.Left + target.Width / 2, target.Top + target.Height / 2));
            if (target.Width < 1 || target.Height < 1 || !bounds.Contains(target) || Pid(hit) != mainPid ||
                !(hit == renderer || IsChild(hit, renderer) || IsChild(renderer, hit)) || Renderer(panel) != renderer)
                throw new InvalidOperationException("钉钉搜索区域被遮挡或已变化，已停止。");
            string value = edit.get_accValue(0) ?? "";
            if (query != null && value != query)
                throw new InvalidOperationException("钉钉搜索关键词已变化，已停止。");
            Check(panel);
            return value;
        }

        Point? Result(RosterMatch match, long elapsedMs) {
            int top = Location(tabs[Documents], 0).Bottom;
            var words = new List<DocumentWord>();
            foreach (var pair in labels) {
                var node = pair.Item1;
                int id = pair.Item2;
                var rect = Location(node, id);
                if (rect.Top < top) continue;
                var text = node.get_accName(id);
                if (String.IsNullOrWhiteSpace(text)) continue;
                bool visible = (Number(node.get_accState(id)) & (Unavailable | Invisible | Offscreen)) == 0;
                words.Add(new DocumentWord(text, rect, visible));
            }
            // 已输入后只补读缺失的结果区。分类、关键词和渲染窗口仍由 MSAA 在识别前后核对。
            return match.ReadResult(words.ToArray(), bounds, dpi, () => {
                if (elapsedMs < 650) return null;
                Verify(Title, Location(edit, 0));
                var image = Labels(panel, Int32.MaxValue);
                Verify(Title, Location(edit, 0));
                return UniqueResult(image.Where(label => label.Center.Y >= top));
            });
        }

        public static Tuple<Point, Action> Find(IntPtr panel, RosterMatch match) {
            SearchView page = null;
            IntPtr host = IntPtr.Zero;
            string initial = null;
            bool needsInput = false;
            // Chromium 首次启用辅助功能时会异步建树。仅尚未操作且接口不可用时允许 OCR。
            if (!WaitForSearchRead(match, () => {
                page = Read(panel, host, false, match);
                if (page == null) return false;
                if (initial != null && page.section != initial) throw new InvalidOperationException(Changed);
                initial = page.section;
                host = page.renderer;
                var query = page.Verify(null, Location(page.edit, 0));
                needsInput = match.NeedsInput(query);
                if (initial != Documents) {
                    var tab = page.tabs[Documents];
                    if (!Usable(tab, Tab) || tab.get_accName(0) != Documents) throw new InvalidOperationException(Changed);
                    page.Verify(query, Location(tab, 0));
                }
                return true;
            }, 1500, 90, true)) {
                Check(panel);
                return null;
            }
            if (initial != Documents) {
                Check(panel);
                page.tabs[Documents].accDoDefaultAction(0);
                if (!WaitForSearchRead(match, () => {
                    page = Read(panel, host, false);
                    if (page.section != initial && page.section != Documents) throw new InvalidOperationException(Changed);
                    match.NeedsInput(page.Verify(null, Location(page.edit, 0)));
                    return page.section == Documents;
                }, 1800, 80)) throw new InvalidOperationException("钉钉搜索分类未能切换，已停止。");
            }
            if (needsInput) {
                page.Verify("", Location(page.edit, 0));
                page.edit.set_accValue(0, Title);
            }
            var timer = Stopwatch.StartNew();
            Point? result = null;
            Func<bool> read = () => {
                page = Read(panel, host, true);
                var query = page.Verify(null, Location(page.edit, 0));
                result = match.Observe(page.section, query, () => page.Result(match, timer.ElapsedMilliseconds),
                    timer.ElapsedMilliseconds);
                if (!result.HasValue) return false;
                page.Verify(Title, new Rectangle(result.Value, new Size(1, 1)));
                return true;
            };
            if (!WaitForSearchRead(match, read, 5000, 160)) throw new InvalidOperationException(MissingRoster);
            var point = result.Value;
            Action confirm = () => {
                if (!read() || result != point) throw new InvalidOperationException(Changed);
            };
            return Tuple.Create(point, confirm);
        }
    }

    static Label DocumentTab(List<Label> labels) {
        var docs = labels.Where(l => l.Text == Documents).ToArray();
        if (docs.Length != 1) return null;
        var tab = docs[0];
        return labels.Any(l => l.Text == "聊天记录" && l.Center.X < tab.Center.X &&
            Math.Abs(l.Center.Y - tab.Center.Y) <= 8) ? tab : null;
    }

    static bool SelectedTab(Point point, int dpi) {
        int radius = Math.Max(14, 20 * dpi / 96);
        using (var sample = new Bitmap(radius * 2, radius * 2)) {
            using (var g = Graphics.FromImage(sample))
                g.CopyFromScreen(point.X - radius, point.Y - radius, 0, 0, sample.Size);
            int blue = 0;
            for (int y = 0; y < sample.Height; y++)
                for (int x = 0; x < sample.Width; x++) {
                    var color = sample.GetPixel(x, y);
                    if (color.B - color.R >= 75 && color.B - color.G >= 30) blue++;
                }
            return blue >= radius;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct GuiThread {
        public int Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public Rect CaretBounds;
    }
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(int thread, ref GuiThread info);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern int GetClassName(IntPtr w, StringBuilder text, int size);

    static bool SearchFocus(string windowClass, IntPtr panel, IntPtr active, IntPtr focusRoot) {
        return windowClass == "DtQtWebView" && panel != IntPtr.Zero && active == panel && focusRoot == panel;
    }

    static void CheckSearchFocus(IntPtr panel) {
        Check(panel);
        var info = new GuiThread { Size=Marshal.SizeOf(typeof(GuiThread)) };
        var name = new StringBuilder(128);
        GetClassName(panel, name, name.Capacity);
        if (panel == main || Pid(panel) != mainPid || !GetGUIThreadInfo(0, ref info) || Pid(info.Focus) != mainPid ||
            !SearchFocus(name.ToString(), panel, info.Active, GetAncestor(info.Focus, 2)))
            throw new InvalidOperationException("无法确认钉钉搜索框焦点，已停止。");
    }

    // 只有在尚未操作且缺少可用的搜索控件时，才允许 OCR 路径输入。
    static Tuple<Point, Action> OcrResult(IntPtr panel, RosterMatch match) {
        CheckSearchFocus(panel);
        int dpi = Math.Max(96, (int)GetDpiForWindow(panel));
        int height = 220 * dpi / 96;
        scale = 2;
        Label tab = null;
        List<Label> header = null;
        if (!WaitForState(() => {
            header = Labels(panel, height);
            tab = DocumentTab(header);
            return tab != null;
        }, 2600, 150))
            throw new InvalidOperationException("未识别到钉钉全局搜索，请确认已登录且搜索面板没有被遮挡。");
        var query = header.Where(l => l.Center.Y < tab.Center.Y - 10).Select(l => l.Text)
            .Where(text => text != "搜索" && text != "搜索联系人、群组、聊天记录、文档").ToArray();
        if (query.Length > 1) throw new InvalidOperationException("无法确认搜索关键词，已停止。");
        if (match.NeedsInput(query.SingleOrDefault() ?? "")) Type(panel, Title);
        Func<List<Label>, Label> category = labels => {
            var docs = DocumentTab(labels);
            return docs != null && labels.Any(l => l.Text == Title && l.Center.Y < docs.Center.Y) ? docs : null;
        };
        if (!WaitForState(() => (tab = category(Labels(panel, height))) != null, 2600, 150))
            throw new InvalidOperationException("未能确认钉钉搜索关键词，已停止。");
        if (!SelectedTab(tab.Center, dpi)) {
            Click(panel, tab.Center, () => {
                var current = category(Labels(panel, height));
                if (current == null || current.Center != tab.Center)
                    throw new InvalidOperationException("钉钉搜索分类已变化，已停止。");
            });
        }
        var timer = Stopwatch.StartNew();
        Point? result = null;
        Func<bool> read = () => {
            CheckSearchFocus(panel);
            var labels = Labels(panel, Int32.MaxValue);
            tab = category(labels);
            if (tab == null || !SelectedTab(tab.Center, dpi)) { match.Invalidate(); return false; }
            result = match.Observe(Documents, Title, () => UniqueResult(labels.Where(l => l.Center.Y > tab.Center.Y)),
                timer.ElapsedMilliseconds);
            return result.HasValue;
        };
        if (!WaitForState(read, 6500, 160)) throw new InvalidOperationException(MissingRoster);
        var point = result.Value;
        Action confirm = () => {
            if (!read() || result != point) throw new InvalidOperationException("排班表搜索结果已变化，已停止。");
        };
        return Tuple.Create(point, confirm);
    }

    static Dictionary<IntPtr, string[]> Search() {
        if (Caption(main) != "钉钉" || Pid(main) != mainPid)
            throw new InvalidOperationException("钉钉主窗口已切换，已停止。");
        Key(main, 0x11, 0x10, 0x46); // Ctrl+Shift+F
        if (!WaitForState(() => GetForegroundWindow() != main && GetForegroundWindow() != IntPtr.Zero, 2000, 75))
            throw new InvalidOperationException("未出现钉钉搜索浮层，已停止。");
        IntPtr panel = GetForegroundWindow();
        if (panel == main || Pid(panel) != mainPid) throw new InvalidOperationException("未识别到钉钉搜索浮层，已停止。");
        Check(panel);
        var match = new RosterMatch();
        var target = SearchView.Find(panel, match) ?? OcrResult(panel, match);
        var existing = ExistingTabs();
        Click(panel, target.Item1, target.Item2);
        return existing;
    }
}
