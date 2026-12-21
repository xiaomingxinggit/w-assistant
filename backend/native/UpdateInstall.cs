using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class UpdateInstall {
    static bool Same(string a, string b) {
        return String.Equals(Path.GetFullPath(a), Path.GetFullPath(b), StringComparison.OrdinalIgnoreCase);
    }

    static Process Running(string id, string path) {
        var process = Process.GetProcessById(Int32.Parse(id));
        // 持有原进程句柄，避免等待时误用回收后的 PID。
        if (process.Handle == IntPtr.Zero || !Same(process.MainModule.FileName, path))
            throw new InvalidOperationException("启动进程或便携包装器不匹配，已停止更新。");
        return process;
    }

    static FileStream Verified(string path, string digest) {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("更新包路径无效，请重新下载。");
        var file = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        try {
            using (var sha = SHA256.Create()) {
                string actual = BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
                if (actual != digest) throw new InvalidDataException("更新包校验失败，请重新下载。");
            }
            file.Position = 0;
            return file;
        } catch {
            file.Dispose();
            throw;
        }
    }

    static Process Start(string path, string args, string token = null) {
        var start = new ProcessStartInfo(path, args) {
            UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(path)
        };
        // 新包装器会自行设置这些值，安装版不能继承旧便携环境。
        start.EnvironmentVariables.Remove("PORTABLE_EXECUTABLE_DIR");
        start.EnvironmentVariables.Remove("PORTABLE_EXECUTABLE_FILE");
        start.EnvironmentVariables.Remove("PORTABLE_EXECUTABLE_APP_FILENAME");
        start.EnvironmentVariables.Remove("W_ASSISTANT_UPDATE_ACK");
        if (token != null) start.EnvironmentVariables["W_ASSISTANT_UPDATE_ACK"] = token;
        return Process.Start(start);
    }

    static void Restart(string target) {
        using (var app = Start(target, "--updated")) {
            if (app.WaitForExit(3000) && app.ExitCode != 0)
                throw new InvalidOperationException("应用启动失败，请手动打开。");
        }
    }

    static void Cleanup(string path) {
        try { File.Delete(path); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }

    static void Swap(string source, string target, string backup) {
        for (int i = 0; ; i++) {
            try { File.Replace(source, target, backup, true); return; }
            catch (Exception e) {
                if (!(e is IOException || e is UnauthorizedAccessException) || i >= 39 ||
                    !File.Exists(source) || !File.Exists(target) || File.Exists(backup)) throw;
                Thread.Sleep(250);
            }
        }
    }

    // 包装器存活时可能仍在解压，只有本次新窗口的就绪回执才能授权删除旧版。
    static bool PortableReady(string target, int timeout) {
        string token = Guid.NewGuid().ToString("N");
        string receipt = Path.Combine(Path.GetDirectoryName(target), ".w-assistant-" + token + ".ready");
        using (var wrapper = Start(target, "--updated", token)) {
            var elapsed = Stopwatch.StartNew();
            do {
                bool exited = wrapper.WaitForExit(100);
                try {
                    var file = new FileInfo(receipt);
                    if (file.Exists && (file.Attributes & FileAttributes.ReparsePoint) == 0 && file.Length == 5 &&
                        File.ReadAllText(receipt) == "ready") {
                        Cleanup(receipt);
                        return true;
                    }
                } catch (IOException) { } catch (UnauthorizedAccessException) { }
                if (exited) throw new InvalidOperationException("新版在启动完成前退出。");
            } while (elapsed.ElapsedMilliseconds < timeout);
            return false;
        }
    }

    internal static void ReplaceAndStart(string staged, string target, string digest, int timeout = 120000) {
        string backup = staged + ".bak";
        if (File.Exists(backup)) throw new InvalidOperationException("备份路径已占用，已停止更新。");
        bool ready;
        try {
            Swap(staged, target, backup);
            using (Verified(target, digest)) ready = PortableReady(target, timeout);
        } catch {
            if (File.Exists(backup)) {
                try {
                    if (File.Exists(target)) Swap(backup, target, null);
                    else File.Move(backup, target);
                } catch {
                    throw new InvalidOperationException("自动恢复失败，旧版已保留在 " + backup);
                }
                try { Restart(target); } catch { }
            }
            throw new InvalidOperationException("免安装版更新失败，原文件已保留。请关闭占用文件的程序后重试。");
        }
        if (!ready) throw new InvalidOperationException("新版仍在运行，尚未确认启动完成。旧版备份已保留在 " + backup);
        Cleanup(backup);
    }

    static void Install(string file, string target, string digest) {
        using (Verified(file, digest))
        using (var installer = Start(file, "/S --updated")) {
            installer.WaitForExit();
            if (installer.ExitCode != 0)
                throw new InvalidOperationException("安装更新失败，请重新运行安装包。错误码 " + installer.ExitCode);
        }
        Restart(target);
    }

    static int Main(string[] args) {
        // 脱离 Electron 后没有控制台，直接向握手管道写入 UTF-8。
        var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        string staged = null;
        bool accepted = false;
        try {
            if (args.Length != 7) throw new InvalidOperationException("更新参数无效。");
            bool portable = args[0] == "portable";
            string file = args[1], digest = args[2], appPath = args[4], target = args[6];
            if (!Path.IsPathRooted(file) || !Path.IsPathRooted(appPath) || !Path.IsPathRooted(target) ||
                !String.Equals(Path.GetFileName(appPath), "w-小助手.exe", StringComparison.OrdinalIgnoreCase) ||
                !String.Equals(Path.GetExtension(target), ".exe", StringComparison.OrdinalIgnoreCase) ||
                (!portable && (args[0] != "installer" || !Same(target, appPath))) ||
                (portable && Same(target, appPath)) || Same(file, target) || Same(file, appPath) ||
                (File.GetAttributes(target) & (FileAttributes.ReadOnly | FileAttributes.ReparsePoint)) != 0)
                throw new InvalidOperationException("更新目标无效或只读，请检查程序位置。");
            using (var app = Running(args[3], appPath))
            using (var wrapper = portable ? Running(args[5], target) : null) {
                if (portable) {
                    string tmp = Path.Combine(Path.GetDirectoryName(target), ".w-assistant-" + Guid.NewGuid().ToString("N") + ".tmp");
                    using (var input = Verified(file, digest))
                    using (var destination = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write)) {
                        staged = tmp;
                        input.CopyTo(destination);
                        destination.Flush(true);
                    }
                }
                using (Verified(staged ?? file, digest)) { }
                output.WriteLine("READY");
                if (new StreamReader(Console.OpenStandardInput(), Encoding.ASCII).ReadLine() != "INSTALL") return 1;
                output.WriteLine("ACCEPTED");
                accepted = true;
                if (!app.WaitForExit(120000) || (wrapper != null && !wrapper.WaitForExit(60000)))
                    throw new InvalidOperationException("等待旧版退出超时，尚未替换文件，请稍后重试。");
            }
            if (portable) ReplaceAndStart(staged, target, digest);
            else Install(file, target, digest);
            return 0;
        } catch (Exception e) {
            bool invalid = e is InvalidDataException;
            string text = invalid || e is InvalidOperationException ? e.Message : "更新失败，请检查文件占用、磁盘空间及目录权限。";
            text = text.Replace('\u00b7', ' ');
            if (accepted) MessageBox.Show(text, "w-小助手 更新", MessageBoxButtons.OK, MessageBoxIcon.Error);
            else try { output.WriteLine((invalid ? "INVALID " : "ERROR ") + text); } catch (IOException) { }
            return 1;
        } finally {
            if (staged != null) Cleanup(staged);
        }
    }
}
