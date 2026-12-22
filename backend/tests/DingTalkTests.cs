// 改编自 PushCenter 的隔离窗口测试，授权见 ../native/LICENSE-PushCenter.txt。
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static class RosterTests {
    [MTAThread]
    static int Main(string[] args) {
        try {
            ReadRoster.VerifyNative(args[0]);
            Console.WriteLine("OK");
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error);
            return 1;
        }
    }
}

static partial class ReadRoster {
    static void Must(bool value, [System.Runtime.CompilerServices.CallerLineNumber] int line = 0) {
        if (!value) throw new Exception("DingTalkTests.cs line " + line);
    }

    static void Blocked(Action action, [System.Runtime.CompilerServices.CallerLineNumber] int line = 0) {
        try { action(); }
        catch (InvalidOperationException) { return; }
        Must(false, line);
    }

    static void VerifySearch() {
        const string file = "全新直播间排班表.xlsx";
        var point = new Point(-400, 210);
        var match = new RosterMatch();
        Func<Point?> forbidden = () => { throw new Exception("Read stale results"); };
        Blocked(() => match.Observe("聊天记录", Title, forbidden, 500));
        Blocked(() => match.Observe("文档", "旧关键词", forbidden, 500));
        Must(!match.Observe("文档", "", forbidden, 10).HasValue);
        Must(!match.Observe("文档", Title, () => point, 30).HasValue);
        Must(!match.Observe("文档", Title, () => point, 300).HasValue);
        Must(!match.Observe("文档", Title, () => null, 700).HasValue);
        Must(!match.Observe("文档", Title, () => point, 810).HasValue);
        match.Invalidate();
        Must(!match.Observe("文档", Title, () => point, 1100).HasValue);
        var moved = new Point(-400, 300);
        Must(!match.Observe("文档", Title, () => moved, 1500).HasValue);
        Must(!match.Observe("文档", Title, () => moved, 1510).HasValue);
        Must(match.Observe("文档", Title, () => moved, 1900) == moved);
        Blocked(() => match.Observe("文档", "", forbidden, 2000));
        var result = new Label { Text=file, Center=point, Top=190 };
        var backup = new Label { Text="全新直播间排班表备份.xlsx", Center=moved, Top=280 };
        Must(UniqueResult(new[] { result, backup }) == point);
        Must(!UniqueResult(new[] { backup }).HasValue);
        Blocked(() => UniqueResult(new[] { result, new Label { Text=file, Center=moved } }));
        Must(!UniqueResult(new[] { new Label { Text=Title, Center=moved } }).HasValue);
        Must(!UniqueResult(new[] { new Label { Text=file + ".bak", Center=moved } }).HasValue);
        Must(OneHeader(new[] { file }));
        Must(OneHeader(new[] { Title }));
        Must(!OneHeader(new[] { "副本" + file }));
        Must(!OneHeader(new[] { file, Title }));
        Must(!OneHeader(new[] { "全新直播间排班表（1）.xlsx" }));
        Must(SaveName("全新直播间排班表（1）.xlsx"));
        Must(!SaveName("全新直播间排班表（1）.xls"));
    }

    static void VerifyDocumentNames() {
        var panel = new Rectangle(-900, 20, 600, 450);
        var name = new DocumentWord("全新直播间排班表", new Rectangle(-700, 155, 140, 20), true);
        var extension = new DocumentWord(".xlsx", new Rectangle(-560, 155, 45, 20), true);
        var offscreen = new DocumentWord(".xlsx", new Rectangle(-560, 155, 45, 20), false);
        var extra = new DocumentWord(".bak", new Rectangle(-515, 155, 40, 20), true);
        var other = new DocumentWord(".xlsx", new Rectangle(-560, 210, 45, 20), true);
        var whole = new DocumentWord("全新直播间排班表.xlsx", new Rectangle(-700, 280, 184, 20), true);
        Must(DocumentResult(new[] { name, extension }, panel, 1) == new Point(-630, 165));
        Must(DocumentResult(new[] { whole }, panel, 1) == new Point(-608, 290));
        Must(!DocumentResult(new[] { name, other }, panel, 1).HasValue);
        Must(!DocumentResult(new[] { name, extension, extra }, panel, 1).HasValue);
        Blocked(() => DocumentResult(new[] { name, extension, whole }, panel, 1));
        Blocked(() => DocumentResult(new[] { name, offscreen }, panel, 1));
        Blocked(() => DocumentResult(new[] { whole }, new Rectangle(0,0,400,400), 1));
    }

    static void VerifyRetry() {
        var retry = new RosterMatch();
        Must(!retry.NeedsInput(Title));
        Must(!retry.NeedsInput(Title));
        Blocked(() => retry.NeedsInput(""));
        Blocked(() => retry.Observe("文档", "", () => null, 10));
        Blocked(() => retry.Observe("群组", Title, () => null, 800));
        var result = new Point(90, 180);
        Must(!retry.Observe("文档", Title, () => result, 800).HasValue);
        Must(retry.Observe("文档", Title, () => result, 1100) == result);
        Must(new RosterMatch().NeedsInput(""));
        Blocked(() => new RosterMatch().NeedsInput("其他文档"));
        Must(!WaitForSearchRead(new RosterMatch(), () => { throw new IncompleteSearchTree(); }, 60, 15, true));
        Blocked(() => WaitForSearchRead(new RosterMatch(), () => { throw new InvalidOperationException(); }, 60, 15, true));
        var bounds = new Rectangle(0, 0, 500, 320);
        var empty = new DocumentWord[0];
        var unknown = new[] { new DocumentWord("其他表.xlsx", new Rectangle(20, 40, 90, 20), true) };
        Func<Point?> forbidden = () => { throw new Exception("Unexpected OCR"); };
        Must(retry.ReadResult(empty, bounds, 1, () => result) == result);
        Must(!retry.ReadResult(unknown, bounds, 1, forbidden).HasValue);
        Must(!retry.ReadResult(empty, bounds, 1, forbidden).HasValue);
        var panel = new IntPtr(25);
        Must(SearchFocus("DtQtWebView", panel, panel, panel));
        Must(!SearchFocus("QtChat", panel, panel, panel));
        Must(!SearchFocus("DtQtWebView", panel, panel, new IntPtr(34)));
        Must(!SearchFocus("DtQtWebView", panel, new IntPtr(34), panel));
        Must(!SearchFocus("DtQtWebView", panel, panel, IntPtr.Zero));
    }

    static void VerifyIcons() {
        foreach (int dpi in new[] { 1, 2, 3 }) {
            using (var area = new Bitmap(220 * dpi, 220 * dpi)) {
                int x = 144 * dpi, y = 85 * dpi;
                Action<int, int> pixel = (dx, dy) => area.SetPixel(x + dx * dpi, y + dy * dpi, Color.White);
                pixel(0,-5); pixel(0,0); pixel(-3,0); pixel(3,0);
                Must(!DownloadGlyph(area).HasValue);
                pixel(0,7); pixel(-5,7); pixel(5,7); pixel(-8,5); pixel(8,5);
                Must(DownloadGlyph(area) == new Point(x, y));
            }
        }
        var point = new Point(30, 55);
        int checks = 0, scans = 0;
        Must(WaitForDownload(() => ++checks >= 2, () => ++scans < 2 ? (Point?)null : point, 1500) == point);
        Must(checks >= 3 && scans == 2);
        Blocked(() => WaitForDownload(() => false, () => { throw new Exception("Wrong preview"); }, 50));
        Blocked(() => WaitForDownload(() => true, () => null, 50));
        checks = 0;
        Blocked(() => WaitForDownload(() => {
            if (++checks > 1) throw new InvalidOperationException();
            return true;
        }, () => null, 800));
        Must(checks == 2);
        int held = 0;
        WaitForRelease(() => true, () => ++held < 3);
        Must(held == 3);
        Blocked(() => WaitForRelease(() => false, () => false));
    }

    static void VerifyClose() {
        const string file = "全新直播间排班表.xlsx";
        int clicks = 0;
        var opened = new RosterTabs(new[] { "旧表", file }, 1, null);
        var current = new RosterTabs(new[] { "旧表", file }, 1, () => clicks++);
        string[] original = { "旧表" };
        Must(opened.AddedTo(original));
        Must(!opened.AddedTo(null));
        Must(!opened.AddedTo(opened.Titles));
        Must(!opened.AddedTo(new[] { "不同的旧表" }));
        Must(!new RosterTabs(new[] { file, file }, 1, null).AddedTo(new[] { file }));
        Must(!new RosterTabs(new[] { file, "旧表" }, 1, null).AddedTo(original));
        Must(!new RosterTabs(new[] { "全新直播间排班表。xlsx" }, 0, null).IsRoster);
        Must(new RosterTabs(new[] { file }, 0, null).AddedTo(new string[0]));
        RosterTabs observed = null;
        Must(CheckTabs(null, ref observed));
        Must(CheckTabs(opened, ref observed));
        Must(!CheckTabs(null, ref observed));
        Must(CheckTabs(current, ref observed));
        Blocked(() => CheckTabs(new RosterTabs(current.Titles, 0, null), ref observed));
        Blocked(() => CheckTabs(new RosterTabs(new[] { "新表", file }, 1, null), ref observed));

        const string path = "roster.xlsx";
        Func<bool> valid = () => true;
        Action attempt = () => CloseOwnTab(path, original, opened, () => current, valid);
        attempt();
        File.WriteAllBytes(path, new byte[] { 80, 75 });
        attempt();
        using (var stream = File.Create(path))
        using (var archive = new ZipArchive(stream, ZipArchiveMode.Create)) {
            foreach (var name in new[] { "[Content_Types].xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml" })
                using (var writer = new StreamWriter(archive.CreateEntry(name).Open())) writer.Write("<r/>");
        }
        using (var writer = File.OpenWrite(path)) attempt();
        CloseOwnTab(path, opened.Titles, opened, () => current, valid);
        CloseOwnTab(path, original, opened, () => null, valid);
        CloseOwnTab(path, original, opened, () => current, () => false);
        CloseOwnTab(path, original, opened, () => new RosterTabs(opened.Titles, 0, () => clicks++), valid);
        CloseOwnTab(path, original, opened, () => new RosterTabs(new[] { "新表", file }, 1, () => clicks++), valid);
        bool sameWindow = true;
        CloseOwnTab(path, original, opened, () => { sameWindow = false; return current; }, () => sameWindow);
        Must(clicks == 0);
        attempt();
        Must(clicks == 1);
    }

    [DllImport("user32.dll")] static extern void NotifyWinEvent(uint id, IntPtr window, int obj, int child);
    static void VerifyWait() {
        int count = 0;
        Must(WaitForState(() => ++count == 3, 500, 20));
        Must(!WaitForState(() => { Thread.Sleep(80); return true; }, 30, 100));
        var match = new RosterMatch();
        Must(!WaitForSearchRead(match, () => false, 50, 20));
        Blocked(() => WaitForSearchRead(match, () => { throw new IncompleteSearchTree(); }, 50, 20));
        Blocked(() => WaitForSearchRead(match, () => { Thread.Sleep(80); return true; }, 30, 100));
        int frame = 0;
        Must(WaitForSearchRead(match, () => {
            if (++frame == 2) throw new COMException();
            return match.Observe("文档", Title, () => new Point(32, 55), frame * 1000).HasValue;
        }, 800, 20));
        Must(frame == 4);
        using (var control = new Control())
        using (signals = new WindowSignals(Process.GetCurrentProcess().Id)) {
            var handle = control.Handle;
            count = 0;
            using (var timer = new System.Threading.Timer(_ => NotifyWinEvent(0x800A, handle, -4, 0), null, 50, 50)) {
                Must(WaitForState(() => ++count == 3, 1800, 2200));
                Must(!WaitForState(() => false, 150, 250));
            }
        }
        signals = null;
        Blocked(() => WaitForState(() => { Stop(false); return true; }, 300, 50));
        Blocked(() => WaitForState(() => true, 300, 50));
    }

    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, int access, IntPtr security);
    [DllImport("user32.dll", SetLastError=true)] static extern bool SetThreadDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr window);

    static void VerifyLayout() {
        var desk = CreateDesktop("wa-roster-" + Guid.NewGuid().ToString("N"), IntPtr.Zero, IntPtr.Zero,
            0, 0x0001 | 0x0002 | 0x0080, IntPtr.Zero);
        if (desk == IntPtr.Zero || !SetThreadDesktop(desk))
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        Must(DingTalkWindow.CenteredBounds(new Rectangle(-2560,-50,2560,1440),144) ==
            new Rectangle(-2180,70,1800,1200));
        Must(DingTalkWindow.CenteredBounds(new Rectangle(120,48,1000,660),120) ==
            new Rectangle(160,81,920,594));
        // 独立桌面没有常驻消息循环，跨桌面 DestroyWindow 可能阻塞。由测试进程退出统一回收窗体和桌面。
        var form = new Form { StartPosition=FormStartPosition.Manual, Bounds=new Rectangle(52,66,650,448) };
        form.Show();
        var handle = form.Handle;
        var original = form.Bounds;
        foreach (var state in new[] { 1, 2, 3 }) {
            ShowWindow(handle, state);
            using (var layout = new DingTalkWindow(handle, () => form.Handle == handle)) {
                layout.Center(96);
                Must(form.Bounds == DingTalkWindow.CenteredBounds(Screen.FromHandle(handle).WorkingArea, 96));
            }
            Must(IsIconic(handle) == (state == 2));
            Must(IsZoomed(handle) == (state == 3));
            if (state != 1) ShowWindow(handle, 9);
            Must(form.Bounds == original);
        }
        using (var layout = new DingTalkWindow(handle, () => true)) {
            layout.MaximizeDocument();
            Must(IsZoomed(handle));
        }
        Must(form.Bounds == original);
        bool valid = true;
        using (var layout = new DingTalkWindow(handle, () => valid)) {
            layout.Center(96);
            valid = false;
        }
        Must(form.Bounds != original);
        GC.KeepAlive(form);
    }

    internal static void VerifyNative(string mode) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        if (mode == "layout") { VerifyLayout(); return; }
        Must(mode == "contracts");
        VerifySearch();
        VerifyRetry();
        VerifyDocumentNames();
        VerifyIcons();
        VerifyClose();
        VerifyWait();
    }
}
