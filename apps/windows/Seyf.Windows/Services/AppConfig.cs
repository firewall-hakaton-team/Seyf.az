using System.Text.Json;

namespace Seyf.Windows.Services;

/// <summary>
/// %LOCALAPPDATA%\Seyf\config.json. Written with these defaults on first run (the local compose stack). Holds no secrets.
/// </summary>
internal sealed record AppConfig
{
    public string ApiBase { get; init; } = "https://seyf.localhost/api";
    public string Issuer { get; init; } = "https://seyf.localhost/auth/realms/seyf";
    public string ClientId { get; init; } = "seyf-windows";
    public int RedirectPort { get; init; } = 47613;
    public string WebApp { get; init; } = "https://seyf.localhost/";
    /// <summary>Extra root CA (PEM) trusted for these connections only, e.g. Caddy's local CA. Empty: the Windows store.</summary>
    public string? CaFile { get; init; }
    public string Drive { get; init; } = "S:";
    public int IdleLockMinutes { get; init; } = 15;
    public int CacheMiB { get; init; } = 64;
    /// <summary>Show the drive in File Explorer as soon as Seyf is unlocked.</summary>
    public bool MountOnUnlock { get; init; } = true;

    public static string Dir => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Seyf");
    public static string KeysPath => Path.Combine(Dir, "keys.bin");
    private static string ConfigPath => Path.Combine(Dir, "config.json");
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    public void Save()
    {
        Directory.CreateDirectory(Dir);
        var tmp = ConfigPath + ".new";
        File.WriteAllText(tmp, JsonSerializer.Serialize(this, Json));
        File.Move(tmp, ConfigPath, overwrite: true);
    }

    public static AppConfig Load()
    {
        Directory.CreateDirectory(Dir);
        if (!File.Exists(ConfigPath))
        {
            var d = new AppConfig();
            File.WriteAllText(ConfigPath, JsonSerializer.Serialize(d, Json));
            return d;
        }
        var c = JsonSerializer.Deserialize<AppConfig>(File.ReadAllText(ConfigPath), Json) ?? new AppConfig();
        if (!Uri.TryCreate(c.ApiBase, UriKind.Absolute, out var api) || api.Scheme != "https") throw new InvalidDataException("apiBase must be an https URL");
        if (!Uri.TryCreate(c.Issuer, UriKind.Absolute, out var iss) || iss.Scheme != "https") throw new InvalidDataException("issuer must be an https URL");
        if (c.Drive.Length != 2 || !char.IsAsciiLetter(c.Drive[0]) || c.Drive[1] != ':') throw new InvalidDataException("drive must look like S:");
        if (c.IdleLockMinutes is < 1 or > 24 * 60) throw new InvalidDataException("idleLockMinutes must be 1-1440");
        if (c.CacheMiB is < 8 or > 1024) throw new InvalidDataException("cacheMiB must be 8-1024");
        return c;
    }
}
