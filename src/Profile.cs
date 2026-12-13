using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace AgentDesk
{
    internal sealed class BridgeException : Exception
    {
        public BridgeException(string message) : base(message) { }
    }

    internal static class Json
    {
        public static readonly Encoding Utf8 = new UTF8Encoding(false);
        private static JavaScriptSerializer Codec()
        {
            return new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024, RecursionLimit = 40 };
        }
        public static string Encode(object item) { return Codec().Serialize(item); }
        public static T Decode<T>(string text) { return Codec().Deserialize<T>(text); }
        public static object Get(this IDictionary<string, object> obj, string key)
        {
            object found;
            return obj != null && obj.TryGetValue(key, out found) ? found : null;
        }
        public static string Str(this IDictionary<string, object> obj, string key)
        {
            return obj.Get(key) as string;
        }
    }

    // Read the subset of Cordis YAML written by the DSH desktop Models screen.
    // Never load the desktop profile as code or copy other plugins into headless.
    internal sealed class Profile
    {
        public string Provider, Model;
        public string Overlay;
        private const string Invalid = "无法识别 DSH 桌面端的默认模型。请在 DSH 的模型设置中选择可用的默认模型并保存。";
        private static string Scalar(string section, int indent, string name, string allowed, bool optional = false)
        {
            var prefix = "^ {" + indent + "}" + Regex.Escape(name) + ":";
            var rows = Regex.Matches(section, prefix + " *([^\\r\\n]*)", RegexOptions.Multiline);
            if (rows.Count == 0 && optional) return null;
            if (rows.Count != 1) throw new BridgeException(Invalid);
            var raw = rows[0].Groups[1].Value.Trim();
            if (raw.Length >= 2 && (raw[0] == '"' || raw[0] == '\'') && raw[raw.Length-1] == raw[0])
                raw = raw.Substring(1, raw.Length-2);
            if (raw.Length > 512 || !Regex.IsMatch(raw, @"\A(?:" + allowed + @")\z")) throw new BridgeException(Invalid);
            return raw;
        }

        public static Profile Load()
        {
            string home = Environment.GetEnvironmentVariable("DSH_HOME");
            if (String.IsNullOrWhiteSpace(home))
                home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".dsh");
            string file = Path.Combine(home, "profiles", "desktop", "cordis.patch.yml");
            if (!File.Exists(file)) throw new BridgeException(Invalid);
            return Parse(File.ReadAllLines(file, Json.Utf8));
        }

        public static Profile Parse(IEnumerable<string> lines)
        {
            string[] blocks = Regex.Split(String.Join("\n", lines), "(?m)(?=^- )");
            Func<string,string> section = id => blocks.LastOrDefault(b => Regex.IsMatch(b, @"\A- id: " + id + @" *(?:\n|$)")) ?? "";
            var defaults = section("agent-default-model");
            var provider = Scalar(defaults, 4, "provider", @"[a-z][a-z0-9_-]{0,62}");
            var model = Scalar(defaults, 4, "model", @"[a-zA-Z0-9][a-zA-Z0-9:./_-]{0,160}");
            var patch = new StringBuilder();
            if (provider != "deepseek-official" && provider != "deepseek-account")
            {
                string block = Regex.Split(section("llm-pi-ai"), "(?m)(?=^      [^ ])")
                    .LastOrDefault(p => p.StartsWith("      " + provider + ":", StringComparison.Ordinal));
                if (block == null) throw new BridgeException("未在 DSH 的模型列表中找到所选服务。请在 DSH 里检查默认模型。");
                // Fail closed for custom headers, embedded credentials and non-local plain HTTP.
                if (Regex.IsMatch(block, @"(?m)^        (?:headers|apiKey|auth):"))
                    throw new BridgeException("此服务需要额外的身份配置。请在 DSH 使用标准的已保存凭据。");
                string api = Scalar(block, 8, "api", "[a-z0-9-]+", true);
                string keyName = Scalar(block, 8, "apiKeyEnv", "[A-Z][A-Z0-9_]{0,90}", true);
                string url = Scalar(block, 8, "baseURL", @"https?://[a-zA-Z0-9._:/\[\]-]+", true);
                if (url != null)
                {
                    Uri uri;
                    if (!Uri.TryCreate(url, UriKind.Absolute, out uri) || (uri.Scheme != "https" && !uri.IsLoopback) ||
                        uri.UserInfo.Length != 0 || uri.Query.Length != 0 || uri.Fragment.Length != 0)
                        throw new BridgeException(Invalid);
                }
                var route = new Dictionary<string, object>();
                if (url != null) route.Add("baseURL", url);
                if (api != null) route.Add("api", api);
                if (keyName != null) route.Add("apiKeyEnv", keyName);
                route.Add("models", new[] { new { id = model, name = model, input = new[] { "text" } } });
                var providers = new Dictionary<string, object> { { provider, route } };
                patch.AppendLine("- id: llm-pi-ai");
                patch.AppendLine("  config: " + Json.Encode(new { providers }));
            }
            patch.AppendLine("- id: agent-default-model");
            patch.AppendLine("  config: " + Json.Encode(new { provider, model }));
            return new Profile { Provider = provider, Model = model, Overlay = patch.ToString() };
        }
    }
}
