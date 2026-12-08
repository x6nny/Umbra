// Umbra setup / uninstaller (WPF).
// Compiled by build/make-installer.js with the C# compiler that ships with Windows' .NET Framework 4.x,
// so this file sticks to C# 5. The UI is Setup.xaml (an embedded resource, loaded with XamlReader).
//
// Resources: ui.xaml, icon.png, and in the installer also payload.zip (the packed app) and uninstall.exe
// (this same program built without the payload). Without payload.zip, the program runs as the uninstaller.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

namespace UmbraSetup
{
    public static class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            try
            {
                Application app = new Application();
                app.ShutdownMode = ShutdownMode.OnMainWindowClose;
                Setup setup = new Setup(args);
                if (setup.Window == null) return 0; // handed off to a copy in %TEMP% (uninstall)
                app.Run(setup.Window);
                setup.AfterExit();
                return setup.ExitCode;
            }
            catch (Exception e)
            {
                MessageBox.Show(e.ToString(), BuildInfo.ProductName + " Setup", MessageBoxButton.OK, MessageBoxImage.Error);
                return 1;
            }
        }
    }

    public class Setup
    {
        const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + BuildInfo.RegKeyName;
        const string Marker = ".umbra-install";
        const string UninstallRoot = @"Software\Microsoft\Windows\CurrentVersion\Uninstall";

        // The app used to be called "Code Editor". Installing Umbra replaces that install.
        const string LegacyName = "Code Editor";
        const string LegacyMarker = ".code-editor-install";
        static readonly string[] LegacyContextKeys = {
            @"Software\Classes\Directory\shell\CodeEditor",
            @"Software\Classes\Directory\Background\shell\CodeEditor",
            @"Software\Classes\*\shell\CodeEditor"
        };
        class LegacyInstall { public string Key; public string Dir; public string Version; public string QuietUninstall; }
        List<LegacyInstall> legacy = new List<LegacyInstall>();
        static readonly string[] ContextKeys = {
            @"Software\Classes\Directory\shell\" + BuildInfo.RegKeyName,
            @"Software\Classes\Directory\Background\shell\" + BuildInfo.RegKeyName,
            @"Software\Classes\*\shell\" + BuildInfo.RegKeyName
        };

        [DllImport("shell32.dll")]
        static extern void SHChangeNotify(int wEventId, int uFlags, IntPtr dwItem1, IntPtr dwItem2);

        public Window Window;
        public int ExitCode;
        readonly Assembly asm = Assembly.GetExecutingAssembly();
        readonly bool uninstallMode;
        readonly bool fromTemp;
        readonly bool updateMode;   // started by Umbra's updater: install right away, then start Umbra again
        string installDir;
        string existingVersion;
        long payloadSize;
        bool busy;
        bool installed;
        List<Grid> pages = new List<Grid>();

        public Setup(string[] args)
        {
            bool hasPayload = asm.GetManifestResourceNames().Contains("payload.zip");
            uninstallMode = !hasPayload || args.Any(a => a.Equals("/uninstall", StringComparison.OrdinalIgnoreCase));
            fromTemp = args.Any(a => a.Equals("/fromtemp", StringComparison.OrdinalIgnoreCase));
            updateMode = !uninstallMode && args.Any(a => a.Equals("/update", StringComparison.OrdinalIgnoreCase));
            string argDir = ArgValue(args, "/dir");

            ReadExisting();
            if (uninstallMode)
            {
                installDir = argDir ?? Path.GetDirectoryName(asm.Location);
                if (!fromTemp)
                {
                    // An exe can't delete itself, so run the uninstaller from a temporary copy.
                    string tmp = Path.Combine(Path.GetTempPath(), BuildInfo.RegKeyName + "-Uninstall-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".exe");
                    File.Copy(asm.Location, tmp, true);
                    ProcessStartInfo psi = new ProcessStartInfo(tmp, "/uninstall /fromtemp /dir \"" + installDir.TrimEnd('\\') + "\"");
                    psi.UseShellExecute = false;
                    Process.Start(psi);
                    Window = null;
                    return;
                }
            }
            else
            {
                installDir = argDir ?? DefaultDir();
                FindLegacy();
            }
            BuildWindow();
            if (updateMode) Window.Loaded += delegate { StartUpdateMode(); };
        }

        /// Keep the user's earlier choices (shortcuts, right-click menu) and install straight away.
        async void StartUpdateMode()
        {
            string desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), BuildInfo.ProductName + ".lnk");
            string startLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), BuildInfo.ProductName + ".lnk");
            bool known = existingVersion != null;
            Find<CheckBox>("DesktopCb").IsChecked = known ? File.Exists(desktopLnk) : true;
            Find<CheckBox>("StartCb").IsChecked = known ? File.Exists(startLnk) : true;
            Find<CheckBox>("ContextCb").IsChecked = existingContextMenu;
            Find<CheckBox>("LaunchCb").IsChecked = true;
            busy = true;
            Find<TextBlock>("ProgressTitle").Text = "Updating " + BuildInfo.ProductName + "…";
            Find<TextBlock>("ProgressSub").Text = "Waiting for " + BuildInfo.ProductName + " to close…";
            Find<TextBlock>("StatusText").Text = "";
            ShowPage("PageProgress");
            await Task.Run(() => WaitForAppExit(20000));
            busy = false;
            StartInstall();
        }

        static void WaitForAppExit(int ms)
        {
            Process[] procs = Process.GetProcessesByName(Path.GetFileNameWithoutExtension(BuildInfo.ExeName));
            DateTime until = DateTime.Now.AddMilliseconds(ms);
            foreach (Process p in procs)
            {
                try
                {
                    int left = Math.Max(0, (int)(until - DateTime.Now).TotalMilliseconds);
                    if (!p.WaitForExit(left)) p.Kill();
                }
                catch (Exception) { }
            }
            if (procs.Length > 0) Thread.Sleep(500);
        }

        static string ArgValue(string[] args, string name)
        {
            for (int i = 0; i < args.Length - 1; i++)
                if (args[i].Equals(name, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
            return null;
        }

        string DefaultDir()
        {
            if (!string.IsNullOrEmpty(existingDirFromRegistry) && Directory.Exists(existingDirFromRegistry)) return existingDirFromRegistry;
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", BuildInfo.ProductName);
        }

        string existingDirFromRegistry;
        bool existingContextMenu = true;
        void ReadExisting()
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(UninstallKey))
                {
                    if (k == null) return;
                    existingDirFromRegistry = k.GetValue("InstallLocation") as string;
                    existingVersion = k.GetValue("DisplayVersion") as string;
                    object cm = k.GetValue("ContextMenu");
                    if (cm is int) existingContextMenu = (int)cm != 0;
                }
            }
            catch (Exception) { }
        }

        void FindLegacy()
        {
            try
            {
                using (RegistryKey root = Registry.CurrentUser.OpenSubKey(UninstallRoot))
                {
                    if (root == null) return;
                    foreach (string name in root.GetSubKeyNames())
                    {
                        if (name.Equals(BuildInfo.RegKeyName, StringComparison.OrdinalIgnoreCase)) continue;
                        using (RegistryKey k = root.OpenSubKey(name))
                        {
                            if (k == null) continue;
                            string display = k.GetValue("DisplayName") as string ?? "";
                            string publisher = k.GetValue("Publisher") as string ?? "";
                            if (publisher != LegacyName || !(display == LegacyName || display.StartsWith(LegacyName + " "))) continue;
                            LegacyInstall l = new LegacyInstall();
                            l.Key = name;
                            l.Dir = k.GetValue("InstallLocation") as string;
                            l.Version = k.GetValue("DisplayVersion") as string;
                            l.QuietUninstall = k.GetValue("QuietUninstallString") as string;
                            if (string.IsNullOrEmpty(l.Dir))
                            {
                                string icon = (k.GetValue("DisplayIcon") as string ?? "").Split(',')[0].Trim('"');
                                if (icon.Length > 0) try { l.Dir = Path.GetDirectoryName(icon); } catch (Exception) { }
                            }
                            legacy.Add(l);
                        }
                    }
                }
            }
            catch (Exception) { }
        }

        static bool IsLegacyInstall(string dir)
        {
            try { return File.Exists(Path.Combine(dir, LegacyName + ".exe")) || File.Exists(Path.Combine(dir, LegacyMarker)); }
            catch (Exception) { return false; }
        }

        /// Removes the old "Code Editor" install (shortcuts, menu entries, registration and program files).
        /// Settings in %APPDATA%\Code Editor are left alone: Umbra moves them over on its first start.
        void RemoveLegacy(string newDir)
        {
            foreach (LegacyInstall l in legacy)
            {
                if (!string.IsNullOrEmpty(l.QuietUninstall))
                {
                    // installed by the older standard installer: let its own uninstaller run silently
                    try
                    {
                        string cmd = l.QuietUninstall.Trim(), exe, rest = "";
                        if (cmd.StartsWith("\"")) { int q = cmd.IndexOf('"', 1); exe = cmd.Substring(1, q - 1); rest = cmd.Substring(q + 1).Trim(); }
                        else { int sp = cmd.IndexOf(' '); exe = sp < 0 ? cmd : cmd.Substring(0, sp); rest = sp < 0 ? "" : cmd.Substring(sp + 1); }
                        if (File.Exists(exe))
                        {
                            ProcessStartInfo psi = new ProcessStartInfo(exe, rest);
                            psi.UseShellExecute = false;
                            using (Process p = Process.Start(psi)) p.WaitForExit(120000);
                            // it may hand off to a copy of itself; wait for the program files to go
                            for (int i = 0; i < 120 && !string.IsNullOrEmpty(l.Dir) && File.Exists(Path.Combine(l.Dir, LegacyName + ".exe")); i++) Thread.Sleep(500);
                        }
                    }
                    catch (Exception) { }
                }
                DeleteKey(UninstallRoot + "\\" + l.Key);
                try
                {
                    if (!string.IsNullOrEmpty(l.Dir) && Directory.Exists(l.Dir) && IsLegacyInstall(l.Dir) &&
                        !Path.GetFullPath(l.Dir).TrimEnd('\\').Equals(Path.GetFullPath(newDir).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                    {
                        ClearFolder(l.Dir);
                        Retry(delegate { Directory.Delete(l.Dir, true); });
                    }
                }
                catch (Exception) { }
            }
            TryDelete(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), LegacyName + ".lnk"));
            TryDelete(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), LegacyName + ".lnk"));
            foreach (string key in LegacyContextKeys) DeleteKey(key);
        }

        // ------------------------------------------------------------------ UI
        T Find<T>(string name) where T : class { return Window.FindName(name) as T; }

        void BuildWindow()
        {
            using (Stream s = asm.GetManifestResourceStream("ui.xaml"))
                Window = (Window)XamlReader.Load(s);
            Window.Title = BuildInfo.ProductName + (uninstallMode ? " Uninstall" : " Setup");

            BitmapImage icon = LoadImage("icon.png");
            if (icon != null) { Find<Image>("Logo").Source = icon; Window.Icon = icon; }
            Find<TextBlock>("VersionText").Text = "Version " + BuildInfo.Version;

            foreach (string n in new[] { "PageWelcome", "PageProgress", "PageDone", "PageError", "PageUninstall" }) pages.Add(Find<Grid>(n));

            MouseButtonEventHandler drag = delegate (object o, MouseButtonEventArgs e) { if (e.ChangedButton == MouseButton.Left) { try { Window.DragMove(); } catch (Exception) { } } };
            Find<Grid>("TitleBar").MouseLeftButtonDown += drag;
            Find<Border>("Brand").MouseLeftButtonDown += drag;
            Find<Button>("MinBtn").Click += delegate { Window.WindowState = WindowState.Minimized; };
            Find<Button>("CloseBtn").Click += delegate { if (!busy) Window.Close(); };
            Window.Closing += delegate (object o, System.ComponentModel.CancelEventArgs e) { if (busy) e.Cancel = true; };
            Window.KeyDown += delegate (object o, KeyEventArgs e) { if (e.Key == Key.Escape && !busy) Window.Close(); };

            Find<Button>("ErrorCloseBtn").Click += delegate { Window.Close(); };
            Find<Button>("RetryBtn").Click += delegate { ShowPage(uninstallMode ? "PageUninstall" : "PageWelcome"); };
            Find<Button>("FinishBtn").Click += delegate { Finish(); };

            if (uninstallMode) SetupUninstallPage(); else SetupWelcomePage();
        }

        BitmapImage LoadImage(string name)
        {
            try
            {
                Stream s = asm.GetManifestResourceStream(name);
                if (s == null) return null;
                BitmapImage bi = new BitmapImage();
                bi.BeginInit();
                bi.StreamSource = s;
                bi.CacheOption = BitmapCacheOption.OnLoad;
                bi.EndInit();
                bi.Freeze();
                return bi;
            }
            catch (Exception) { return null; }
        }

        void ShowPage(string name)
        {
            foreach (Grid p in pages) p.Visibility = Visibility.Collapsed;
            Grid page = Find<Grid>(name);
            page.Visibility = Visibility.Visible;
            page.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(220)));
            Find<Button>("CloseBtn").IsEnabled = !busy;
        }

        void SetupWelcomePage()
        {
            ShowPage("PageWelcome");
            TextBox pathBox = Find<TextBox>("PathBox");
            pathBox.Text = installDir;
            Find<CheckBox>("ContextCb").IsChecked = existingContextMenu;

            try
            {
                using (Stream s = asm.GetManifestResourceStream("payload.zip"))
                using (ZipArchive zip = new ZipArchive(s, ZipArchiveMode.Read))
                    payloadSize = zip.Entries.Sum(e => e.Length);
            }
            catch (Exception) { payloadSize = 0; }
            if (payloadSize > 0) Find<TextBlock>("SpaceText").Text = "Needs about " + (payloadSize / (1024 * 1024)) + " MB of disk space.";

            if (existingVersion != null)
            {
                bool same = existingVersion == BuildInfo.Version;
                Find<TextBlock>("WelcomeTitle").Text = (same ? "Reinstall " : "Update ") + BuildInfo.ProductName;
                Find<TextBlock>("WelcomeSub").Text = same
                    ? "Version " + existingVersion + " is already installed. Reinstalling repairs it; your settings and themes are kept."
                    : "Version " + existingVersion + " is installed. This updates it to " + BuildInfo.Version + "; your settings and themes are kept.";
                Find<Button>("InstallBtn").Content = same ? "Reinstall" : "Update";
            }
            else if (legacy.Count > 0)
            {
                LegacyInstall l = legacy[0];
                Find<TextBlock>("WelcomeTitle").Text = "Update to " + BuildInfo.ProductName;
                Find<TextBlock>("WelcomeSub").Text = LegacyName + " is now called " + BuildInfo.ProductName + ". This replaces " + LegacyName +
                    (l.Version != null ? " " + l.Version : "") + " — your settings, themes and projects carry over.";
                Find<Button>("InstallBtn").Content = "Update";
            }

            Find<Button>("BrowseBtn").Click += delegate
            {
                using (System.Windows.Forms.FolderBrowserDialog dlg = new System.Windows.Forms.FolderBrowserDialog())
                {
                    dlg.Description = "Choose where to install " + BuildInfo.ProductName;
                    dlg.ShowNewFolderButton = true;
                    try { dlg.SelectedPath = Directory.Exists(pathBox.Text) ? pathBox.Text : Path.GetDirectoryName(pathBox.Text); } catch (Exception) { }
                    if (dlg.ShowDialog() == System.Windows.Forms.DialogResult.OK)
                    {
                        string p = dlg.SelectedPath;
                        if (!IsOurInstall(p) && !p.TrimEnd('\\').EndsWith(BuildInfo.ProductName, StringComparison.OrdinalIgnoreCase))
                            p = Path.Combine(p, BuildInfo.ProductName);
                        pathBox.Text = p;
                    }
                }
            };
            Find<Button>("InstallBtn").Click += delegate { StartInstall(); };
        }

        static bool IsOurInstall(string dir)
        {
            try { return File.Exists(Path.Combine(dir, BuildInfo.ExeName)) || File.Exists(Path.Combine(dir, Marker)); }
            catch (Exception) { return false; }
        }

        // ------------------------------------------------------------------ install
        async void StartInstall()
        {
            string dir;
            try { dir = Path.GetFullPath(Find<TextBox>("PathBox").Text.Trim()); }
            catch (Exception) { Fail("That install location isn't a valid folder path."); return; }
            // never wipe a folder that has other things in it: install into a subfolder instead
            if (Directory.Exists(dir) && !IsOurInstall(dir) && Directory.EnumerateFileSystemEntries(dir).Any())
                dir = Path.Combine(dir, BuildInfo.ProductName);
            installDir = dir;
            if (!CloseRunningApp()) return;

            bool desktop = Find<CheckBox>("DesktopCb").IsChecked == true;
            bool start = Find<CheckBox>("StartCb").IsChecked == true;
            bool context = Find<CheckBox>("ContextCb").IsChecked == true;
            bool update = existingVersion != null || legacy.Count > 0;

            busy = true;
            Find<TextBlock>("ProgressTitle").Text = (update ? "Updating " : "Installing ") + BuildInfo.ProductName + "…";
            Find<TextBlock>("ProgressSub").Text = "Installing to " + dir;
            ShowPage("PageProgress");
            try
            {
                await Task.Run(() => Install(dir, desktop, start, context));
                busy = false;
                installed = true;
                Find<TextBlock>("DoneTitle").Text = BuildInfo.ProductName + (update ? " is updated" : " is ready");
                Find<TextBlock>("DoneSub").Text = updateMode ? "Starting " + BuildInfo.ProductName + "…" : desktop || start
                    ? "You'll find it " + (desktop && start ? "on your desktop and in the Start menu." : desktop ? "on your desktop." : "in the Start menu.")
                    : "It's installed in " + dir + ".";
                ShowPage("PageDone");
                if (updateMode)
                {
                    System.Windows.Threading.DispatcherTimer t = new System.Windows.Threading.DispatcherTimer();
                    t.Interval = TimeSpan.FromMilliseconds(1300);
                    t.Tick += delegate { t.Stop(); Finish(); };
                    t.Start();
                }
            }
            catch (Exception e)
            {
                busy = false;
                Fail(e.Message + (e.InnerException != null ? "\n" + e.InnerException.Message : ""));
            }
        }

        void Fail(string message)
        {
            Find<TextBox>("ErrorBox").Text = message;
            ShowPage("PageError");
        }

        void Report(double fraction, string status)
        {
            Window.Dispatcher.BeginInvoke(new Action(delegate
            {
                Find<ProgressBar>("Bar").Value = Math.Max(0, Math.Min(1, fraction)) * 1000;
                Find<TextBlock>("PercentText").Text = (int)Math.Round(fraction * 100) + "%";
                if (status != null) Find<TextBlock>("StatusText").Text = status;
            }));
        }

        void Install(string dir, bool desktop, bool start, bool context)
        {
            Report(0, "Preparing…");
            if (legacy.Count > 0) { Report(0, "Removing the old " + LegacyName + "…"); RemoveLegacy(dir); }
            if (Directory.Exists(dir) && (IsOurInstall(dir) || IsLegacyInstall(dir))) ClearFolder(dir);
            Directory.CreateDirectory(dir);
            string fullDir = Path.GetFullPath(dir).TrimEnd('\\') + "\\";

            // unpack the app
            byte[] buf = new byte[1 << 16];
            long done = 0;
            long lastTick = 0;
            using (Stream s = asm.GetManifestResourceStream("payload.zip"))
            using (ZipArchive zip = new ZipArchive(s, ZipArchiveMode.Read))
            {
                long total = Math.Max(1, zip.Entries.Sum(e => e.Length));
                foreach (ZipArchiveEntry entry in zip.Entries)
                {
                    string name = entry.FullName.Replace('\\', '/');
                    while (name.StartsWith("./")) name = name.Substring(2);
                    if (name.Length == 0) continue;
                    string target = Path.GetFullPath(Path.Combine(dir, name.Replace('/', '\\')));
                    if (!target.StartsWith(fullDir, StringComparison.OrdinalIgnoreCase)) continue; // stay inside the install folder
                    if (name.EndsWith("/")) { Directory.CreateDirectory(target); continue; }
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    using (Stream src = entry.Open())
                    using (FileStream dst = new FileStream(target, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 16))
                    {
                        int n;
                        while ((n = src.Read(buf, 0, buf.Length)) > 0)
                        {
                            dst.Write(buf, 0, n);
                            done += n;
                            long now = Environment.TickCount;
                            if (now - lastTick > 60) { lastTick = now; Report(0.94 * done / total, name); }
                        }
                    }
                }
            }

            Report(0.95, "Adding the uninstaller…");
            string uninstaller = Path.Combine(dir, "Uninstall " + BuildInfo.ProductName + ".exe");
            using (Stream s = asm.GetManifestResourceStream("uninstall.exe"))
            {
                if (s != null) using (FileStream f = File.Create(uninstaller)) s.CopyTo(f);
            }
            File.WriteAllText(Path.Combine(dir, Marker), BuildInfo.Version);
            try { File.SetAttributes(Path.Combine(dir, Marker), FileAttributes.Hidden); } catch (Exception) { }

            Report(0.97, "Creating shortcuts…");
            string exe = Path.Combine(dir, BuildInfo.ExeName);
            string desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), BuildInfo.ProductName + ".lnk");
            string startLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), BuildInfo.ProductName + ".lnk");
            if (desktop) MakeShortcut(desktopLnk, exe, dir); else TryDelete(desktopLnk);
            if (start) MakeShortcut(startLnk, exe, dir); else TryDelete(startLnk);

            Report(0.99, "Registering…");
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(UninstallKey))
            {
                k.SetValue("DisplayName", BuildInfo.ProductName);
                k.SetValue("DisplayVersion", BuildInfo.Version);
                k.SetValue("Publisher", BuildInfo.Publisher);
                k.SetValue("DisplayIcon", "\"" + exe + "\",0");
                k.SetValue("InstallLocation", dir);
                k.SetValue("UninstallString", "\"" + uninstaller + "\" /uninstall");
                k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                k.SetValue("EstimatedSize", (int)(payloadSize / 1024), RegistryValueKind.DWord);
                k.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd"));
                k.SetValue("ContextMenu", context ? 1 : 0, RegistryValueKind.DWord);
            }
            if (context)
            {
                SetContextKey(ContextKeys[0], exe, "%V");
                SetContextKey(ContextKeys[1], exe, "%V");
                SetContextKey(ContextKeys[2], exe, "%1");
            }
            else foreach (string key in ContextKeys) DeleteKey(key);
            SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);
            Report(1, "Done");
        }

        static void SetContextKey(string key, string exe, string arg)
        {
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(key))
            {
                k.SetValue("", "Open with " + BuildInfo.ProductName);
                k.SetValue("Icon", "\"" + exe + "\"");
            }
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(key + @"\command"))
                k.SetValue("", "\"" + exe + "\" \"" + arg + "\"");
        }

        static void DeleteKey(string key)
        {
            try { Registry.CurrentUser.DeleteSubKeyTree(key, false); } catch (Exception) { }
        }

        static void TryDelete(string file)
        {
            try { if (File.Exists(file)) File.Delete(file); } catch (Exception) { }
        }

        static void MakeShortcut(string lnkPath, string target, string workDir)
        {
            Type t = Type.GetTypeFromProgID("WScript.Shell");
            object shell = Activator.CreateInstance(t);
            try
            {
                object lnk = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                Type lt = lnk.GetType();
                lt.InvokeMember("TargetPath", BindingFlags.SetProperty, null, lnk, new object[] { target });
                lt.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, lnk, new object[] { workDir });
                lt.InvokeMember("IconLocation", BindingFlags.SetProperty, null, lnk, new object[] { target + ",0" });
                lt.InvokeMember("Description", BindingFlags.SetProperty, null, lnk, new object[] { BuildInfo.Description });
                lt.InvokeMember("Save", BindingFlags.InvokeMethod, null, lnk, null);
                Marshal.FinalReleaseComObject(lnk);
            }
            finally { Marshal.FinalReleaseComObject(shell); }
        }

        /// Empties an install folder (only ever called on a folder that has our exe or marker in it).
        void ClearFolder(string dir)
        {
            foreach (string f in Directory.GetFiles(dir)) Retry(delegate { File.SetAttributes(f, FileAttributes.Normal); File.Delete(f); });
            foreach (string d in Directory.GetDirectories(dir)) Retry(delegate { Directory.Delete(d, true); });
        }

        static void Retry(Action a)
        {
            for (int i = 0; ; i++)
            {
                try { a(); return; }
                catch (Exception)
                {
                    if (i >= 8) throw;
                    Thread.Sleep(350);
                }
            }
        }

        /// Asks to close the app (or the old Code Editor) if it's running (its files can't be replaced while it runs).
        bool CloseRunningApp()
        {
            Process[] procs = Process.GetProcessesByName(Path.GetFileNameWithoutExtension(BuildInfo.ExeName))
                .Concat(Process.GetProcessesByName(LegacyName)).ToArray();
            if (procs.Length == 0) return true;
            if (updateMode)
            {
                // Umbra closed itself for the update (WaitForAppExit); stop anything left over
                foreach (Process p in procs) { try { if (!p.WaitForExit(2000)) p.Kill(); } catch (Exception) { } }
                Thread.Sleep(300);
                return true;
            }
            MessageBoxResult r = MessageBox.Show(Window,
                BuildInfo.ProductName + " is running. Close it and continue?\n\nSave your work first — unsaved changes will be lost.",
                Window.Title, MessageBoxButton.OKCancel, MessageBoxImage.Warning);
            if (r != MessageBoxResult.OK) return false;
            foreach (Process p in procs) { try { p.CloseMainWindow(); } catch (Exception) { } }
            Mouse.OverrideCursor = Cursors.Wait;
            try
            {
                foreach (Process p in procs)
                {
                    try { if (!p.WaitForExit(3000)) p.Kill(); } catch (Exception) { }
                }
                Thread.Sleep(400);
            }
            finally { Mouse.OverrideCursor = null; }
            return true;
        }

        void Finish()
        {
            if (installed && !uninstallMode && Find<CheckBox>("LaunchCb").IsChecked == true)
            {
                try
                {
                    ProcessStartInfo psi = new ProcessStartInfo(Path.Combine(installDir, BuildInfo.ExeName));
                    psi.WorkingDirectory = installDir;
                    psi.UseShellExecute = true;
                    Process.Start(psi);
                }
                catch (Exception e) { MessageBox.Show(Window, "Couldn't start " + BuildInfo.ProductName + ": " + e.Message, Window.Title); }
            }
            Window.Close();
        }

        // ------------------------------------------------------------------ uninstall
        void SetupUninstallPage()
        {
            ShowPage("PageUninstall");
            Find<TextBlock>("UninstallSub").Text = "This removes " + BuildInfo.ProductName + (existingVersion != null ? " " + existingVersion : "") +
                " from " + installDir + ", along with its shortcuts and right-click menu entries.";
            Find<Button>("CancelUninstallBtn").Click += delegate { Window.Close(); };
            Find<Button>("UninstallBtn").Click += delegate { StartUninstall(); };
            Find<Button>("RetryBtn").Content = "Back";
        }

        async void StartUninstall()
        {
            if (!CloseRunningApp()) return;
            bool removeData = Find<CheckBox>("RemoveDataCb").IsChecked == true;
            string dir = installDir;
            busy = true;
            Find<TextBlock>("ProgressTitle").Text = "Uninstalling " + BuildInfo.ProductName + "…";
            Find<TextBlock>("ProgressSub").Text = "Removing " + dir;
            ShowPage("PageProgress");
            try
            {
                await Task.Run(() => Uninstall(dir, removeData));
                busy = false;
                Find<TextBlock>("DoneTitle").Text = BuildInfo.ProductName + " was removed";
                Find<TextBlock>("DoneSub").Text = removeData ? "Your settings were deleted too." : "Your settings are kept in case you install it again.";
                Find<CheckBox>("LaunchCb").Visibility = Visibility.Collapsed;
                Find<Button>("FinishBtn").Content = "Close";
                ShowPage("PageDone");
            }
            catch (Exception e)
            {
                busy = false;
                Fail(e.Message);
            }
        }

        void Uninstall(string dir, bool removeData)
        {
            Report(0.1, "Removing shortcuts…");
            TryDelete(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), BuildInfo.ProductName + ".lnk"));
            TryDelete(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), BuildInfo.ProductName + ".lnk"));
            Report(0.2, "Removing registry entries…");
            foreach (string key in ContextKeys) DeleteKey(key);
            DeleteKey(UninstallKey);
            SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);

            Report(0.3, "Removing files…");
            if (Directory.Exists(dir) && IsOurInstall(dir))
            {
                ClearFolder(dir);
                Retry(delegate { Directory.Delete(dir, true); });
            }
            if (removeData)
            {
                Report(0.85, "Removing settings…");
                string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), BuildInfo.ProductName);
                try { if (Directory.Exists(data)) Directory.Delete(data, true); } catch (Exception) { }
                string oldData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), LegacyName);
                try { if (Directory.Exists(oldData)) Directory.Delete(oldData, true); } catch (Exception) { }
            }
            Report(1, "Done");
        }

        /// The temporary uninstaller copy deletes itself once it has closed.
        public void AfterExit()
        {
            if (!fromTemp) return;
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", "/c ping 127.0.0.1 -n 3 > nul & del /f /q \"" + asm.Location + "\"");
                psi.CreateNoWindow = true;
                psi.UseShellExecute = false;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(psi);
            }
            catch (Exception) { }
        }
    }
}
