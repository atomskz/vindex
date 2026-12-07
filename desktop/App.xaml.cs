using System;
using System.Windows;

namespace Vindex
{
    public partial class App : Application
    {
        internal bool IsDark { get; private set; }

        protected override void OnStartup(StartupEventArgs e)
        {
            SetTheme(Preferences.DarkTheme);
            base.OnStartup(e);
        }

        internal void SetTheme(bool dark)
        {
            if (dark == IsDark) return;
            var palette = dark ? "Dark" : "Light";
            Resources.MergedDictionaries[0] = new ResourceDictionary { Source = new Uri($"Themes/{palette}.xaml", UriKind.Relative) };
            IsDark = dark;
        }
    }
}
