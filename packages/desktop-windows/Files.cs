using System.Diagnostics;
using Microsoft.VisualBasic.FileIO;

namespace Argonium;

sealed partial class MainWindow
{
    static readonly HashSet<string> Documents = new(StringComparer.OrdinalIgnoreCase)
        { ".txt", ".md", ".json", ".csv", ".pdf", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".log" };

    object? Files(string? op, string? path)
    {
        if (op == "pick")
        {
            using var picker = new FolderBrowserDialog { InitialDirectory = path ?? "" };
            return picker.ShowDialog(this) == DialogResult.OK ? picker.SelectedPath : null;
        }
        if (path == null || !Path.IsPathFullyQualified(path) || !char.IsAsciiLetter(path[0]) ||
            path[1] != ':' || path.AsSpan(2).Contains(':'))
            throw new IOException("Invalid local path");
        var full = Path.GetFullPath(path);
        var directory = Directory.Exists(full);
        if (!directory && !File.Exists(full)) throw new IOException("Missing file");
        var link = File.GetAttributes(full).HasFlag(FileAttributes.ReparsePoint);
        switch (op)
        {
            case "trash":
                if (link || Path.GetPathRoot(full) == full ||
                    Path.TrimEndingDirectorySeparator(full).Equals(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                        StringComparison.OrdinalIgnoreCase)) throw new IOException("Protected path");
                if (directory) FileSystem.DeleteDirectory(full, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
                else FileSystem.DeleteFile(full, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
                break;
            case "open" when !link && (directory || Documents.Contains(Path.GetExtension(full))):
                Process.Start(new ProcessStartInfo(full) { UseShellExecute = true });
                break;
            case "open":
            case "reveal":
                Process.Start(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"),
                    $"/select,\"{full}\"");
                break;
            default: throw new InvalidOperationException("Unknown file action");
        }
        return null;
    }
}
