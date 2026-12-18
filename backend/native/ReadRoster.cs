// 改编自 PushCenter 的排班下载组件，授权见 LICENSE-PushCenter.txt。
using System;
using System.Linq;
using System.Drawing;
using System.Drawing.Imaging;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using System.Runtime.InteropServices;
using Windows.Storage.Streams;
using Microsoft.Win32;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;

static class ReadRoster {
    const string Title = "全新直播间排班表";
    static OcrEngine engine;
    static int mainPid;
    static IntPtr main;
    static int scale = 2;

    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Explicit, Size=40)]
    struct Input {
        [FieldOffset(0)] public uint type;
        [FieldOffset(8)] public ushort key;
        [FieldOffset(10)] public ushort scan;
        [FieldOffset(12)] public uint flags;
    }
    delegate bool EnumProc(IntPtr h, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc fn, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr w, int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr w);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] data, int size);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(int flags, int x, int y, int data, UIntPtr extra);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);

    static int Pid(IntPtr w) { int pid; GetWindowThreadProcessId(w, out pid); return pid; }
    static string Caption(IntPtr w) {
        var sb = new StringBuilder(512);
        GetWindowText(w, sb, sb.Capacity);
        return sb.ToString();
    }
    static string ProcessName(IntPtr w) {
        try { using (var process = Process.GetProcessById(Pid(w))) return process.ProcessName.ToLowerInvariant(); }
        catch { return ""; }
    }
    static IntPtr Find(Func<IntPtr, bool> isTarget) {
        IntPtr result = IntPtr.Zero;
        EnumWindows((h, _) => {
            if (!IsWindowVisible(h) || !isTarget(h)) return true;
            result = h;
            return false;
        }, IntPtr.Zero);
        return result;
    }
    static bool Activate(IntPtr w) {
        if (IsIconic(w)) ShowWindow(w, 9);
        SetForegroundWindow(w);
        for (int i = 0; i < 10 && GetForegroundWindow() != w; i++) Thread.Sleep(100);
        return GetForegroundWindow() == w;
    }
    static IntPtr MainWindow() {
        return Find(w => Caption(w) == "钉钉" && ProcessName(w) == "dingtalk");
    }
    static void Launch() {
        main = MainWindow();
        if (main == IntPtr.Zero || !Activate(main)) {
            string command = Registry.GetValue(@"HKEY_CLASSES_ROOT\dingtalk\shell\open\command", "", "") as string;
            var match = Regex.Match(command ?? "", "^\"([^\"]+\\\\DingtalkScheme.exe)\"", RegexOptions.IgnoreCase);
            var root = match.Success ? Path.GetDirectoryName(match.Groups[1].Value) :
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "DingDing");
            var exe = Path.Combine(root, "DingtalkLauncher.exe");
            if (!File.Exists(exe)) throw new InvalidOperationException("没有找到钉钉客户端，请先打开电脑版钉钉。");
            Process.Start(new ProcessStartInfo(exe) { UseShellExecute = false });
            for (int i = 0; i < 80; i++) {
                Thread.Sleep(250);
                main = MainWindow();
                if (main != IntPtr.Zero && (GetForegroundWindow() == main || (i == 3 && Activate(main)))) break;
                if (i == 8) Console.WriteLine("FOCUS");
            }
        }
        if (main == IntPtr.Zero) throw new InvalidOperationException("未找到钉钉主窗口，请完成登录后重试。");
        mainPid = Pid(main);
        if (GetForegroundWindow() != main) throw new InvalidOperationException("钉钉未进入前台，请先打开主窗口再同步。");
        Thread.Sleep(300);
    }
    static void Check(IntPtr w) {
        if (w == IntPtr.Zero || GetForegroundWindow() != w || (Pid(w) != mainPid && ProcessName(w) != "dingtalkdoc"))
            throw new InvalidOperationException("钉钉窗口已切换，操作已停止，请重新同步。");
        if (new[] { 0x10, 0x11, 0x12, 0x5B, 0x5C }.Any(k => GetAsyncKeyState(k) < 0))
            throw new InvalidOperationException("检测到按键操作，请松开快捷键后重试。");
    }
    static void Send(IntPtr w, List<Input> keys) {
        Check(w);
        if (SendInput((uint)keys.Count, keys.ToArray(), 40) != keys.Count) throw new InvalidOperationException("钉钉未能接收操作，请检查前台窗口。");
    }
    static void Key(IntPtr w, params ushort[] codes) {
        var keys = new List<Input>();
        foreach (var key in codes) keys.Add(new Input { type=1, key=key });
        foreach (var key in codes.Reverse()) keys.Add(new Input { type=1, key=key, flags=2 });
        Send(w, keys);
    }
    static void Type(IntPtr w, string query) {
        var keys = new List<Input>();
        foreach (char c in query) {
            keys.Add(new Input { type=1, scan=c, flags=4 });
            keys.Add(new Input { type=1, scan=c, flags=6 });
        }
        Send(w, keys);
    }
    static void Click(IntPtr w, Point p) {
        Check(w);
        if (Pid(WindowFromPoint(p)) != Pid(w)) throw new InvalidOperationException("搜索结果被其他窗口遮挡，请重新同步。");
        SetCursorPos(p.X, p.Y);
        Check(w);
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }

    class Label {
        public string Text;
        public Point Center;
        public int Top;
    }

    static List<Label> Labels(IntPtr w, int maxHeight) {
        Check(w);
        Rect rect; GetWindowRect(w, out rect);
        int width = Math.Min(rect.Right - rect.Left, (int)OcrEngine.MaxImageDimension / scale);
        int height = Math.Min(rect.Bottom - rect.Top, maxHeight);
        if (width < 200 || height < 50) return new List<Label>();
        using (var screen = new Bitmap(width, height, PixelFormat.Format32bppArgb))
        using (var enlarged = new Bitmap(width * scale, height * scale, PixelFormat.Format32bppArgb)) {
            using (var g = Graphics.FromImage(screen)) g.CopyFromScreen(rect.Left, rect.Top, 0, 0, screen.Size);
            using (var g = Graphics.FromImage(enlarged)) g.DrawImage(screen, 0, 0, enlarged.Width, enlarged.Height);
            var bits = enlarged.LockBits(new Rectangle(Point.Empty, enlarged.Size), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            var pixels = new byte[bits.Stride * bits.Height];
            Marshal.Copy(bits.Scan0, pixels, 0, pixels.Length);
            enlarged.UnlockBits(bits);
            // 搜索关键词用浅橙色显示。用颜色中最暗的通道还原文字，避免 OCR 漏掉“全新”。
            for (int i = 0; i < pixels.Length; i += 4) {
                byte dark = Math.Min(pixels[i], Math.Min(pixels[i + 1], pixels[i + 2]));
                pixels[i] = pixels[i+1] = pixels[i+2] = dark;
                pixels[i+3] = 255;
            }
            IBuffer buffer;
            using (var writer = new DataWriter()) { writer.WriteBytes(pixels); buffer = writer.DetachBuffer(); }
            using (var bitmap = SoftwareBitmap.CreateCopyFromBuffer(buffer, BitmapPixelFormat.Bgra8,
                enlarged.Width, enlarged.Height, BitmapAlphaMode.Ignore)) {
                var op = engine.RecognizeAsync(bitmap);
                while (op.Status == Windows.Foundation.AsyncStatus.Started) Thread.Sleep(20);
                var result = op.GetResults();
                return result.Lines.Where(l => l.Words.Count > 0).Select(l => {
                    var word = l.Words[l.Words.Count / 2].BoundingRect;
                    return new Label {
                        Text=Regex.Replace(l.Text, @"\s+", ""),
                        Top=(int)word.Y / scale,
                        Center=new Point(rect.Left + (int)(word.X + word.Width / 2) / scale,
                            rect.Top + (int)(word.Y + word.Height / 2) / scale)
                    };
                }).ToList();
            }
        }
    }

    static IntPtr SearchPanel(string term) {
        Key(main, 0x11, 0x10, 0x46); // Ctrl+Shift+F
        Thread.Sleep(650);
        IntPtr panel = GetForegroundWindow();
        var labels = Labels(panel, 220);
        if (panel == main || !labels.Any(l => l.Text.Contains("聊天记录")) || !labels.Any(l => l.Text.Contains("文档")))
            throw new InvalidOperationException("未识别到钉钉全局搜索，请确认已登录且搜索面板没有被遮挡。");
        Key(panel, 0x11, 0x41);
        Type(panel, term);
        Thread.Sleep(950);
        return panel;
    }

    static void Search() {
        var panel = SearchPanel("全新");
        for (int i = 0; i < 8; i++) {
            scale = 4 - i % 3;
            var labels = Labels(panel, 410);
            var matches = labels.Where(l => Regex.IsMatch(l.Text, "^" + Title + @"[.。\u00b7]xlsx$", RegexOptions.IgnoreCase)).ToArray();
            if (matches.Length > 1) throw new InvalidOperationException("发现多份同名排班表，请核对后重试。");
            if (matches.Length == 1) {
                Click(panel, matches[0].Center);
                return;
            }
            Thread.Sleep(500);
        }
        throw new InvalidOperationException("钉钉没有显示唯一的《全新直播间排班表.xlsx》，请检查文档权限或手动导入。");
    }

    static IntPtr Preview() {
        for (int i = 0; i < 18; i++) {
            Thread.Sleep(480);
            IntPtr w = GetForegroundWindow();
            if (ProcessName(w) != "dingtalkdoc") continue;
            scale = 2 + i % 2;
            var lines = Labels(w, 150);
            if (lines.Any(l => l.Text.Contains(Title) && l.Top > 40)) return w;
        }
        throw new InvalidOperationException("没有确认到指定的钉钉文档预览，请检查文件访问权限。");
    }

    // 通过箭头、底部托盘和留白核验下载图标。相邻的分享、编辑、菜单都不满足这些条件。
    static Point DownloadPoint(IntPtr w) {
        Check(w);
        Rect bounds; GetWindowRect(w, out bounds);
        int left = bounds.Right - 220;
        using (var area = new Bitmap(220, 220)) {
            using (var g = Graphics.FromImage(area)) g.CopyFromScreen(left, bounds.Top, 0, 0, area.Size);
            for (int y = 52; y <= 186; y++) {
                double k = y / 85.0;
                int origin = (int)Math.Round(220 - 76 * k);
                for (int x = origin - 12; x <= origin + 12; x++) {
                    int background = area.GetPixel(x + (int)(12 * k), y).G;
                    Func<int, int, bool> ink = (dx, dy) =>
                        Math.Abs(area.GetPixel(x + (int)Math.Round(k * dx), y + (int)Math.Round(k * dy)).G - background) >= 85;
                    if (!ink(0, -5) || !ink(0, 0) || !ink(0, 7)) continue;
                    if (ink(5,-5) || ink(-5,-5) || ink(0,5) || ink(-5,3) || ink(5,3)) continue;
                    if (!ink(-5,7) || !ink(5,7) || !ink(-8,5) || !ink(8,5)) continue;
                    if ((!ink(-3,1) && !ink(-3,0)) || (!ink(3,1) && !ink(3,0))) continue;
                    return new Point(left+x, bounds.Top+y);
                }
            }
        }
        throw new InvalidOperationException("预览里没有识别到下载图标，请确认可下载并放大钉钉文档窗口。");
    }

    static void SaveAs(IntPtr w, string target) {
        if (ProcessName(w) != "dingtalkdoc" || Caption(w) != "另存为") throw new InvalidOperationException("未找到钉钉的另存为对话框。");
        var dialog = AutomationElement.FromHandle(w);
        var inputs = dialog.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit));
        var save = dialog.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "1"));
        ValuePattern field = null;
        foreach (AutomationElement input in inputs) {
            object pattern;
            if (!input.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) continue;
            var value = (ValuePattern)pattern;
            var name = value.Current.Value;
            if (input.Current.AutomationId == "1001" && Regex.IsMatch(name, "^" + Title + @"(?:\s*[（(]\d+[）)])?(?:\.xlsx)?$", RegexOptions.IgnoreCase))
                field = value;
        }
        if (field == null || save == null || !save.Current.Name.Contains("保存"))
            throw new InvalidOperationException("下载文件名与目标不符或无法确认保存按钮，已停止。");
        if (File.Exists(target)) throw new InvalidOperationException("临时文件已存在，请重新同步。");
        Check(w);
        field.SetValue(target);
        Thread.Sleep(160);
        if (!String.Equals(field.Current.Value, target, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("未能确认本次下载路径，请重新同步。");
        Check(w);
        ((InvokePattern)save.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
        Console.WriteLine("SAVED");
    }

    [MTAThread]
    static int Main(string[] args) {
        Console.OutputEncoding = new UTF8Encoding(false);
        try {
            string folder = Path.Combine(Path.GetTempPath(), "w-assistant", "roster");
            if (args.Length != 1 || !Regex.IsMatch(args[0], @"^roster-[0-9a-f]{32}\.xlsx$"))
                throw new InvalidOperationException("下载文件名无效。");
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            Directory.CreateDirectory(folder);
            string target = Path.Combine(folder, args[0]);
            engine = OcrEngine.TryCreateFromLanguage(new Language("zh-CN"));
            if (engine == null) throw new InvalidOperationException("请先安装 Windows 简体中文 OCR 语言包，再继续。");
            Launch();
            Console.WriteLine("READY");
            Search();
            var preview = Preview();
            Console.WriteLine("OPENED");
            DownloadPoint(preview);
            Key(preview, 0x11, 0x52); // 仅限排班表预览的 Ctrl+R。
            Console.WriteLine("REFRESH");
            Thread.Sleep(1800);
            if (Preview() != preview) throw new InvalidOperationException("文档窗口发生变化，已停止下载。");
            var point = DownloadPoint(preview);
            Click(preview, point);
            Console.WriteLine("DOWNLOAD");
            for (int i = 0; i < 40; i++) {
                Thread.Sleep(250);
                IntPtr w = GetForegroundWindow();
                if (w == preview) continue;
                if (Pid(w) != Pid(preview)) throw new InvalidOperationException("下载对话框失去焦点，请重新同步。");
                if (Caption(w) != "另存为") continue;
                SaveAs(w, target);
                return 0;
            }
            throw new InvalidOperationException("未出现钉钉另存为对话框，请检查下载设置。");
        } catch (InvalidOperationException e) {
            Console.WriteLine("ERROR " + e.Message.Replace('\n', ' '));
            return 1;
        } catch (Exception) {
            Console.WriteLine("ERROR 无法操作钉钉，请检查窗口、文档权限和简体中文 OCR。");
            return 1;
        }
    }
}
