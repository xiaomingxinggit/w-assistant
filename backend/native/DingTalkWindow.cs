// 改编自 PushCenter 的排班下载组件，授权见 LICENSE-PushCenter.txt。
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// 只在当前任务持有原始位置。窗口被关闭或句柄易主时不再操作。
sealed class DingTalkWindow : IDisposable {
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct Placement {
        public int Length, Flags, Show;
        public Point MinPosition, MaxPosition;
        public Rect Normal;
    }

    [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr w, ref Placement placement);
    [DllImport("user32.dll")] static extern bool SetWindowPlacement(IntPtr w, ref Placement placement);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect rect);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int width, int height, int flags);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr w);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr w, int command);

    const int Minimized = 2, Maximize = 3, MinimizeWithoutFocus = 7, Restore = 9;
    const int RestoreToMaximized = 0x0002, AsyncPlacement = 0x0004;
    const int KeepZOrder = 0x0004 | 0x0010 | 0x0200; // NOZORDER | NOACTIVATE | NOOWNERZORDER
    readonly IntPtr window;
    readonly Func<bool> owner;
    Placement original;
    volatile bool finished;

    public IntPtr Handle { get { return window; } }

    public DingTalkWindow(IntPtr w, Func<bool> sameOwner) {
        window = w;
        owner = sameOwner;
        original.Length = Marshal.SizeOf(typeof(Placement));
        if (!owner() || !GetWindowPlacement(window, ref original))
            throw new InvalidOperationException("无法记录钉钉窗口位置，请重新打开钉钉再试。");
    }

    public static Rectangle CenteredBounds(Rectangle work, uint dpi) {
        double scale = dpi == 0 ? 1 : dpi / 96.0;
        int width = Math.Min((int)Math.Round(1200 * scale), work.Width * 92 / 100);
        int height = Math.Min((int)Math.Round(800 * scale), work.Height * 90 / 100);
        return new Rectangle(work.Left + (work.Width-width)/2, work.Top + (work.Height-height)/2, width, height);
    }

    public void Center(uint dpi) {
        if (finished || !owner()) throw new InvalidOperationException("钉钉主窗口已切换，已停止。");
        var work = Screen.FromHandle(window).WorkingArea;
        if (IsIconic(window)) ShowWindow(window, Restore);
        if (IsZoomed(window)) ShowWindow(window, Restore);
        var bounds = CenteredBounds(work, dpi);
        if (finished || !owner() || !SetWindowPos(window, IntPtr.Zero, bounds.X, bounds.Y, bounds.Width, bounds.Height, KeepZOrder))
            throw new InvalidOperationException("无法调整钉钉窗口，请重新打开钉钉再试。");
        // 等待缩放和布局稳定，再识别浮层和输入区。小屏上客户端可能强制最小尺寸。
        bool adjusted = false;
        for (int i = 0; i < 8; i++) {
            Thread.Sleep(80);
            Rect current;
            if (finished || !owner() || !GetWindowRect(window, out current)) break;
            if (IsZoomed(window) || IsIconic(window)) continue;
            int width = current.Right-current.Left, height = current.Bottom-current.Top;
            if (width < bounds.Width - 2 || height < bounds.Height - 2) continue;
            int x = work.Left + (work.Width-width)/2, y = work.Top + (work.Height-height)/2;
            if (Math.Abs(x-current.Left) <= 2 && Math.Abs(y-current.Top) <= 2) {
                if (i > 0) return;
            } else if (!adjusted && i > 0) {
                SetWindowPos(window, IntPtr.Zero, x, y, width, height, KeepZOrder);
                adjusted = true;
            }
        }
        throw new InvalidOperationException("钉钉主窗口尚未居中，请稍后重试。");
    }

    public void MaximizeDocument() {
        if (finished || !owner()) throw new InvalidOperationException("文档窗口已切换，已停止。");
        if (IsZoomed(window)) return;
        ShowWindow(window, Maximize);
        for (int i = 0; i < 5; i++) {
            Thread.Sleep(100);
            if (finished || !owner()) break;
            if (IsZoomed(window)) return;
        }
        throw new InvalidOperationException("未能最大化钉钉文档，请检查窗口后重试。");
    }

    public void Dispose() {
        lock (this) {
            if (finished) return;
            finished = true;
            if (!owner()) return;
            // WINDOWPLACEMENT 保留工作区坐标，不能直接当作 SetWindowPos 的屏幕坐标。
            if (original.Show == Minimized) original.Show = MinimizeWithoutFocus;
            else if (original.Show != Maximize) original.Flags &= ~RestoreToMaximized;
            // 钉钉消息循环阻塞时也要让还原请求留在它的队列里，不能无限等待目标线程。
            original.Flags |= AsyncPlacement;
            SetWindowPlacement(window, ref original);
        }
    }
}
