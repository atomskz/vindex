using System;
using System.IO;
using System.Security;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace Vindex
{
    internal sealed class SearchSettings
    {
        public string[] Suppliers { get; set; }
        public string Mode { get; set; } = "auto";
        public string AutotradeCity { get; set; }
        public string EmexLocationId { get; set; }
        public string ArmtekPickup { get; set; }
        public string ArmtekRetailOrg { get; set; }
        public string IntervalMs { get; set; }
    }

    internal static class Preferences
    {
        private const string Key = @"HKEY_CURRENT_USER\Software\Vindex";

        private static bool AccessError(Exception e) => e is IOException || e is UnauthorizedAccessException || e is SecurityException;

        private static object Read(string name)
        {
            try { return Registry.GetValue(Key, name, null); }
            catch (Exception e) when (AccessError(e)) { return null; }
        }

        private static bool Write(string name, object value)
        {
            try { Registry.SetValue(Key, name, value); return true; }
            catch (Exception e) when (AccessError(e)) { return false; }
        }

        internal static bool DarkTheme => Equals(Read("DarkTheme"), 1);
        internal static bool SaveTheme(bool dark) => Write("DarkTheme", dark ? 1 : 0);

        internal static SearchSettings LoadSearch()
        {
            if (Read("Search") is string json)
            {
                try { return new JavaScriptSerializer().Deserialize<SearchSettings>(json) ?? new SearchSettings(); }
                catch (Exception e) when (e is ArgumentException || e is InvalidOperationException || e is FormatException) { }
            }
            return new SearchSettings();
        }

        internal static bool SaveSearch(SearchSettings settings) =>
            Write("Search", new JavaScriptSerializer().Serialize(settings));
    }
}
