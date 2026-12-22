// 改编自 PushCenter 的排班下载组件，授权见 LICENSE-PushCenter.txt。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using PreviewIdentity = System.Tuple<System.IntPtr, int, string, string>;

static partial class ReadRoster {
    const string Shell = "钉钉 - 文档";

    static PreviewIdentity Identity(IntPtr w) {
        return Tuple.Create(w, Pid(w), ProcessName(w), Caption(w));
    }

    sealed class RosterTabs {
        public readonly string[] Titles;
        public readonly int Active;
        public readonly Action Close;

        public RosterTabs(string[] titles, int active, Action close) {
            Titles = titles;
            Active = active;
            Close = close;
        }

        public bool IsRoster {
            get {
                return Active >= 0 && Active < Titles.Length && RosterFile(Titles[Active]) && Titles.Count(RosterFile) == 1;
            }
        }

        public bool AddedTo(string[] original) {
            return original != null && IsRoster && Titles.Where((title, i) => i != Active).SequenceEqual(original);
        }

        public bool Matches(RosterTabs other) {
            return other != null && Active == other.Active && Titles.SequenceEqual(other.Titles);
        }
    }

    // 仅接受文档外壳的直接子项，工作表内容和下载面板里的按钮不能用于关闭标签页。
    static RosterTabs ReadDocumentTabs(PreviewIdentity preview) {
        try {
            var w = preview.Item1;
            if (preview.Item3 != "dingtalkdoc" || preview.Item4 != Shell || !preview.Equals(Identity(w))) return null;
            var shell = AutomationElement.FromHandle(w).FindFirst(TreeScope.Descendants, new AndCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document),
                new PropertyCondition(AutomationElement.NameProperty, "appName")));
            if (shell == null) return null;
            var items = shell.FindAll(TreeScope.Children, Condition.TrueCondition).Cast<AutomationElement>().ToArray();
            var groups = items.Where(item => item.Current.ControlType == ControlType.Group).ToArray();
            if (groups.Length == 0 || groups[0].Current.Name != "文档首页" ||
                !items.Any(item => item.Current.ControlType == ControlType.Button && item.Current.Name == "新建")) return null;
            var titles = groups.Skip(1).Select(item => item.Current.Name).ToArray();
            int selected = -1;
            Action close = null;
            for (int i = 0; i < titles.Length; i++) {
                var buttons = groups[i+1].FindAll(TreeScope.Children,
                    new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
                if (buttons.Count == 0) continue;
                if (buttons.Count != 1 || selected != -1) return null;
                var button = buttons[0];
                selected = i;
                object pattern;
                if (!RosterFile(titles[i]) || !button.Current.IsEnabled || button.Current.IsOffscreen ||
                    !Regex.IsMatch(button.Current.Name, "^(关闭(此?标签页)?)?$") ||
                    !button.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) continue;
                close = () => {
                    Check(w);
                    if (IsWindowEnabled(w) && preview.Equals(Identity(w))) ((InvokePattern)pattern).Invoke();
                };
            }
            return new RosterTabs(titles, selected, close);
        } catch (Exception) { return null; }
    }

    static Dictionary<IntPtr, string[]> ExistingTabs() {
        var existing = new Dictionary<IntPtr, string[]>();
        if (!EnumWindows((w, _) => { existing[w] = null; return true; }, IntPtr.Zero)) return null;
        foreach (var window in existing.Keys.ToArray()) {
            if (Caption(window) != Shell || ProcessName(window) != "dingtalkdoc") continue;
            var tabs = ReadDocumentTabs(Identity(window));
            if (tabs != null) existing[window] = tabs.Titles;
        }
        return existing;
    }

    static bool OneHeader(IEnumerable<string> headers) {
        return headers.Count(text => text == Title || OcrFile(text)) == 1;
    }

    static bool HasHeader(IntPtr w) {
        int dpi = Math.Max(96, (int)GetDpiForWindow(w));
        var lines = Labels(w, 150 * dpi / 96);
        return OneHeader(lines.Where(l => l.Top > 40 * dpi / 96).Select(l => l.Text));
    }

    static bool CheckTabs(RosterTabs current, ref RosterTabs opened) {
        if (current == null) return opened == null;
        if (!current.IsRoster || (opened != null && !opened.Matches(current)))
            throw new InvalidOperationException("排班表标签已切换，已停止。");
        if (opened == null) opened = current;
        return true;
    }

    static bool SamePreview(PreviewIdentity preview, ref RosterTabs opened) {
        var w = preview.Item1;
        Check(w);
        if (!preview.Equals(Identity(w))) throw new InvalidOperationException("文档窗口发生变化，已停止下载。");
        if (!HasHeader(w) || !CheckTabs(ReadDocumentTabs(preview), ref opened)) return false;
        Check(w);
        return preview.Equals(Identity(w));
    }

    static PreviewIdentity Preview(Dictionary<IntPtr, string[]> existing, out RosterTabs opened) {
        PreviewIdentity preview = null;
        RosterTabs observed = null;
        int attempt = 0;
        if (!WaitForState(() => {
            var w = GetForegroundWindow();
            if (w == IntPtr.Zero || Pid(w) == mainPid) return false;
            preview = Identity(w);
            if (preview.Item3 != "dingtalkdoc" || preview.Item4 == "另存为")
                throw new InvalidOperationException("文档窗口发生变化，已停止下载。");
            Check(w);
            scale = 2 + attempt++ % 2;
            if (preview.Item4 == Shell) {
                var tabs = ReadDocumentTabs(preview);
                if (tabs != null) {
                    if (!tabs.IsRoster || !preview.Equals(Identity(w))) return false;
                    observed = tabs;
                    return true;
                }
                // 新开的窄窗口可能截断标题。只允许这次新增的文档外壳先放大，再核验完整标题。
                if (existing != null && !existing.ContainsKey(w)) return preview.Equals(Identity(w));
            }
            return HasHeader(w) && preview.Equals(Identity(w));
        }, 9000, 180)) throw new InvalidOperationException("没有确认到指定的钉钉文档预览，请检查文件访问权限。");
        opened = observed;
        return preview;
    }

    static bool WorkbookReady(string path) {
        try {
            using (var file = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                if (file.Length < 128 || file.Length > 24 * 1024 * 1024) return false;
                using (var archive = new ZipArchive(file, ZipArchiveMode.Read)) {
                    return archive.GetEntry("[Content_Types].xml") != null && archive.GetEntry("xl/workbook.xml") != null &&
                        archive.Entries.Any(item => item.FullName.StartsWith("xl/worksheets/sheet", StringComparison.Ordinal)
                            && item.FullName.EndsWith(".xml", StringComparison.Ordinal) && item.Length > 0);
                }
            }
        } catch (IOException) { return false; }
        catch (InvalidDataException) { return false; }
    }

    static void CloseOwnTab(string target, string[] original, RosterTabs opened, Func<RosterTabs> read, Func<bool> verify) {
        if (opened == null || !opened.AddedTo(original) || !WorkbookReady(target) || !verify()) return;
        var current = read();
        if (!opened.Matches(current) || current.Close == null || !verify()) return;
        ThrowIfStopped();
        current.Close();
    }

    // 另存为返回时文件可能还没写完。关闭只针对本次新开的一个标签，不向文档窗口发关闭消息。
    static void CloseSavedRoster(PreviewIdentity preview, Dictionary<IntPtr, string[]> existing, IntPtr dialog,
        string target, RosterTabs opened) {
        if (existing == null || opened == null) return;
        string[] original;
        if (!existing.TryGetValue(preview.Item1, out original)) original = new string[0];
        if (!opened.AddedTo(original)) return;
        try {
            long size = 0;
            DateTime modified = DateTime.MinValue;
            var stable = Stopwatch.StartNew();
            if (!WaitForState(() => {
                if (IsWindowVisible(dialog) || GetForegroundWindow() == dialog) return false;
                Check(preview.Item1);
                var file = new FileInfo(target);
                if (!file.Exists || file.Length == 0) return false;
                if (file.Length != size || file.LastWriteTimeUtc != modified) {
                    size = file.Length;
                    modified = file.LastWriteTimeUtc;
                    stable.Restart();
                }
                return stable.ElapsedMilliseconds >= 250 && WorkbookReady(target);
            }, 10000, 180)) return;
            CloseOwnTab(target, original, opened, () => ReadDocumentTabs(preview), () => SamePreview(preview, ref opened));
        } catch (Exception) {
            // 前台或文档发生变化时保留标签，下载原件仍由主进程校验。
        }
    }

    static Point WaitForDownload(Func<bool> samePreview, Func<Point?> read, int timeout) {
        Point? point = null;
        if (!WaitForState(() => samePreview() && (point = read()).HasValue, timeout, 180))
            throw new InvalidOperationException("没有确认排班标题和下载图标，请检查文档权限。");
        return point.Value;
    }

    static void Download(Dictionary<IntPtr, string[]> existing, string target) {
        RosterTabs opened;
        var preview = Preview(existing, out opened);
        IntPtr w = preview.Item1;
        signals.Dispose();
        signals = new WindowSignals(preview.Item2);
        documentLayout = new DingTalkWindow(w, () => preview.Equals(Identity(w)));
        Check(w);
        documentLayout.MaximizeDocument();
        Func<bool> same = () => SamePreview(preview, ref opened);
        WaitForDownload(same, () => DownloadPoint(w), 4500);
        Console.WriteLine("OPENED");
        if (!same()) throw new InvalidOperationException("排班表预览已切换，已停止。");
        Key(w, 0x11, 0x52); // 仅限已核验的排班表预览。
        Console.WriteLine("REFRESH");
        // 刷新开始时旧标题仍可能留在屏幕上。
        if (stopped.WaitOne(1800)) ThrowIfStopped();
        var point = WaitForDownload(same, () => DownloadPoint(w), 8500);
        Click(w, point, () => {
            if (!same() || DownloadPoint(w) != point)
                throw new InvalidOperationException("排班表或下载位置已变化，已停止。");
        });
        Console.WriteLine("DOWNLOAD");
        IntPtr dialog = IntPtr.Zero;
        if (!WaitForState(() => {
            dialog = GetForegroundWindow();
            if (dialog == w || dialog == IntPtr.Zero) return false;
            if (Pid(dialog) != preview.Item2) throw new InvalidOperationException("下载对话框失去焦点，请重新同步。");
            return Caption(dialog) == "另存为";
        }, 10000, 180)) throw new InvalidOperationException("未出现钉钉另存为对话框，请检查下载设置。");
        SaveAs(dialog, preview, target);
        CloseSavedRoster(preview, existing, dialog, target, opened);
    }
}
