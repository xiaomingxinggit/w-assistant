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
using PreviewIdentity = System.Tuple<System.IntPtr, int, string, string>;

static partial class ReadRoster {
    const string Title = "全新直播间排班表";
    static OcrEngine engine;
    static int mainPid;
    static IntPtr main;
    static volatile DingTalkWindow mainLayout, documentLayout;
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
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr w);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr w, int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr w);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] data, int size);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr w, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr w, uint command);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr w);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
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
        ThrowIfStopped();
        if (IsIconic(w)) ShowWindow(w, 9);
        SetForegroundWindow(w);
        return WaitForState(() => GetForegroundWindow() == w, 1000, 100);
    }
    static IntPtr MainWindow() {
        IntPtr window = Find(w => Caption(w) == "钉钉" && ProcessName(w) == "dingtalk");
        if (window == IntPtr.Zero) return window;
        // 必须在激活最小化窗口之前保留原始位置，启动器重试时不能覆盖。
        if (mainLayout == null) {
            mainPid = Pid(window);
            mainLayout = new DingTalkWindow(window, () => mainPid > 0 && Pid(window) == mainPid &&
                ProcessName(window) == "dingtalk" && Caption(window) == "钉钉");
            signals = new WindowSignals(mainPid);
        } else if (mainLayout.Handle != window || Pid(window) != mainPid) {
            throw new InvalidOperationException("钉钉主窗口已切换，已停止。");
        }
        return window;
    }
    static void Launch() {
        ThrowIfStopped();
        main = MainWindow();
        if (main == IntPtr.Zero || !Activate(main)) {
            string command = Registry.GetValue(@"HKEY_CLASSES_ROOT\dingtalk\shell\open\command", "", "") as string;
            var match = Regex.Match(command ?? "", "^\"([^\"]+\\\\DingtalkScheme.exe)\"", RegexOptions.IgnoreCase);
            var root = match.Success ? Path.GetDirectoryName(match.Groups[1].Value) :
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "DingDing");
            var exe = Path.Combine(root, "DingtalkLauncher.exe");
            if (!File.Exists(exe)) throw new InvalidOperationException("没有找到钉钉客户端，请先打开电脑版钉钉。");
            ThrowIfStopped();
            using (Process.Start(new ProcessStartInfo(exe) { UseShellExecute = false })) {}
            var launch = Stopwatch.StartNew();
            bool requested = false, prompted = false;
            WaitForState(() => {
                main = MainWindow();
                if (main != IntPtr.Zero) {
                    if (GetForegroundWindow() == main) return true;
                    if (!requested && launch.ElapsedMilliseconds >= 1000) {
                        requested = true;
                        if (Activate(main)) return true;
                    }
                }
                if (!prompted && launch.ElapsedMilliseconds >= 2250) {
                    prompted = true;
                    Console.WriteLine("FOCUS");
                }
                return false;
            }, 20000, 250);
        }
        if (main == IntPtr.Zero) throw new InvalidOperationException("未找到钉钉主窗口，请完成登录后重试。");
        if (GetForegroundWindow() != main) throw new InvalidOperationException("钉钉未进入前台，请先打开主窗口再同步。");
        WaitForRelease(() => GetForegroundWindow() == main && Pid(main) == mainPid && Caption(main) == "钉钉",
            () => GetAsyncKeyState(0x01) < 0 || GetAsyncKeyState(0x02) < 0);
        Check(main);
        mainLayout.Center(GetDpiForWindow(main));
        Check(main);
    }
    static void WaitForRelease(Func<bool> sameWindow, Func<bool> pressed) {
        // FOCUS 提示后，按下鼠标就能激活窗口。只在首次激活时等待这次点击结束。
        if (!WaitForState(() => {
            if (!sameWindow()) throw new InvalidOperationException("钉钉主窗口已切换，已停止。");
            return !pressed();
        }, 1000, 45)) throw new InvalidOperationException("请松开鼠标后重试。");
    }
    static void Check(IntPtr w) {
        ThrowIfStopped();
        if (w == IntPtr.Zero || GetForegroundWindow() != w || !IsWindowVisible(w) || !IsWindowEnabled(w) ||
            (Pid(w) != mainPid && ProcessName(w) != "dingtalkdoc"))
            throw new InvalidOperationException("钉钉窗口已切换，操作已停止，请重新同步。");
        if (new[] { 0x01, 0x02, 0x10, 0x11, 0x12, 0x5B, 0x5C }.Any(k => GetAsyncKeyState(k) < 0))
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
        CheckSearchFocus(w);
        Send(w, keys);
    }
    static bool Hit(IntPtr w, Point point) {
        IntPtr hit = WindowFromPoint(point);
        return Pid(hit) == Pid(w) && GetAncestor(hit, 2) == w;
    }
    static void Click(IntPtr w, Point p, Action confirm) {
        Check(w);
        if (!Hit(w, p) || !SetCursorPos(p.X, p.Y))
            throw new InvalidOperationException("钉钉控件被遮挡或已变化，请重新同步。");
        Check(w);
        confirm();
        Check(w);
        Point cursor;
        if (!GetCursorPos(out cursor) || cursor != p || !Hit(w, cursor))
            throw new InvalidOperationException("鼠标位置或钉钉控件已变化，已停止。");
        ThrowIfStopped();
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
        Rect rect;
        if (!GetWindowRect(w, out rect)) throw new InvalidOperationException("无法读取钉钉窗口位置。");
        int width = rect.Right - rect.Left;
        int height = Math.Min(rect.Bottom - rect.Top, maxHeight);
        int limit = (int)OcrEngine.MaxImageDimension;
        if (width > limit || height > limit) throw new InvalidOperationException("钉钉窗口过大，请降低缩放后重试。");
        scale = Math.Min(scale, limit / Math.Max(1, Math.Max(width, height)));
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
                while (op.Status == Windows.Foundation.AsyncStatus.Started) {
                    if (stopped.WaitOne(20)) { op.Cancel(); ThrowIfStopped(); }
                }
                Check(w);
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

    static Point? DownloadPoint(IntPtr w) {
        Check(w);
        int size = Math.Max(220, (int)GetDpiForWindow(w) * 220 / 192);
        Rect bounds;
        if (!GetWindowRect(w, out bounds) || bounds.Right - bounds.Left < size || bounds.Bottom - bounds.Top < size)
            throw new InvalidOperationException("无法确认钉钉文档窗口大小。");
        int left = bounds.Right - size;
        using (var area = new Bitmap(size, size)) {
            using (var g = Graphics.FromImage(area)) g.CopyFromScreen(left, bounds.Top, 0, 0, area.Size);
            var point = DownloadGlyph(area);
            if (!point.HasValue) return null;
            return new Point(left + point.Value.X, bounds.Top + point.Value.Y);
        }
    }

    // 通过箭头、底部托盘和留白核验下载图标。相邻的分享、编辑、菜单都不满足这些条件。
    static Point? DownloadGlyph(Bitmap area) {
        for (int y = 52; y <= area.Height * 186 / 220; y++) {
            double k = y / 85.0;
            int origin = (int)Math.Round(area.Width - 76 * k);
            for (int x = origin - 12; x <= origin + 12; x++) {
                int background = area.GetPixel(x + (int)(12 * k), y).G;
                Func<int, int, bool> ink = (dx, dy) =>
                    Math.Abs(area.GetPixel(x + (int)Math.Round(k * dx), y + (int)Math.Round(k * dy)).G - background) >= 85;
                if (!ink(0, -5) || !ink(0, 0) || !ink(0, 7)) continue;
                if (ink(5,-5) || ink(-5,-5) || ink(0,5) || ink(-5,3) || ink(5,3)) continue;
                if (!ink(-5,7) || !ink(5,7) || !ink(-8,5) || !ink(8,5)) continue;
                if ((!ink(-3,1) && !ink(-3,0)) || (!ink(3,1) && !ink(3,0))) continue;
                return new Point(x, y);
            }
        }
        return null;
    }

    static bool SaveName(string name) {
        return Regex.IsMatch(name, @"\A" + Title + @"(?:\s*[（(]\d+[）)])?(?:\.xlsx)?\z", RegexOptions.IgnoreCase);
    }

    static void CheckDialog(IntPtr dialog, PreviewIdentity preview) {
        Check(dialog);
        if (!preview.Equals(Identity(preview.Item1)) || Pid(dialog) != preview.Item2 ||
            GetWindow(dialog, 4) != preview.Item1 || Caption(dialog) != "另存为")
            throw new InvalidOperationException("未能确认排班表的另存为窗口，已停止。");
    }

    static void SaveAs(IntPtr w, PreviewIdentity preview, string target) {
        CheckDialog(w, preview);
        var dialog = AutomationElement.FromHandle(w);
        var inputs = dialog.FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
            new PropertyCondition(AutomationElement.AutomationIdProperty, "1001")));
        var buttons = dialog.FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
            new PropertyCondition(AutomationElement.AutomationIdProperty, "1")));
        if (inputs.Count != 1 || buttons.Count != 1 || !buttons[0].Current.Name.Contains("保存"))
            throw new InvalidOperationException("无法确认文件名或保存按钮，已停止。");
        var field = (ValuePattern)inputs[0].GetCurrentPattern(ValuePattern.Pattern);
        var save = (InvokePattern)buttons[0].GetCurrentPattern(InvokePattern.Pattern);
        CheckDialog(w, preview);
        if (!SaveName(field.Current.Value)) throw new InvalidOperationException("下载文件名与排班表不符，已停止。");
        if (File.Exists(target)) throw new InvalidOperationException("临时文件已存在，请重新同步。");
        CheckDialog(w, preview);
        field.SetValue(target);
        if (!WaitForState(() => {
            CheckDialog(w, preview);
            return String.Equals(field.Current.Value, target, StringComparison.OrdinalIgnoreCase);
        }, 1200, 80) || File.Exists(target) || !buttons[0].Current.IsEnabled)
            throw new InvalidOperationException("未能确认本次下载路径，请重新同步。");
        CheckDialog(w, preview);
        save.Invoke();
        Console.WriteLine("SAVED");
    }

    [MTAThread]
    static int Main(string[] args) {
        Console.OutputEncoding = new UTF8Encoding(false);
        Timer deadline = null;
        try {
            if (args.Length != 1 || !Regex.IsMatch(args[0], @"\Aroster-[0-9a-f]{32}\.xlsx\z"))
                throw new InvalidOperationException("下载文件名无效。");
            int timeout;
            if (Int32.TryParse(Environment.GetEnvironmentVariable("W_ASSISTANT_ROSTER_TIMEOUT_MS"), out timeout) && timeout >= 5000) {
                deadline = new Timer(_ => Stop(true), null, timeout - 2000, Timeout.Infinite);
                new Thread(ListenForStop) { IsBackground=true }.Start();
            }
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            string folder = Path.Combine(Path.GetTempPath(), "w-assistant", "roster");
            Directory.CreateDirectory(folder);
            string target = Path.Combine(folder, args[0]);
            engine = OcrEngine.TryCreateFromLanguage(new Language("zh-CN"));
            if (engine == null) throw new InvalidOperationException("请先安装 Windows 简体中文 OCR 语言包，再继续。");
            Launch();
            Console.WriteLine("READY");
            var existing = Search();
            Download(existing, target);
            ThrowIfStopped();
            return 0;
        } catch (InvalidOperationException e) {
            if (timedOut) Console.WriteLine("TIMEOUT");
            Console.WriteLine("ERROR " + e.Message.Replace('\n', ' ').Replace('\r', ' '));
            return 1;
        } catch (Exception) {
            if (timedOut) Console.WriteLine("TIMEOUT");
            Console.WriteLine("ERROR 无法操作钉钉，请检查窗口、文档权限和简体中文 OCR。");
            return 1;
        } finally {
            if (deadline != null) deadline.Dispose();
            RestoreWindows();
            if (signals != null) signals.Dispose();
        }
    }
}
