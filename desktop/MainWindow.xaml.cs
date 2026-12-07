using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;

namespace Vindex
{
    public partial class MainWindow : Window
    {
        private readonly CancellationTokenSource lifetime = new CancellationTokenSource();
        private readonly SearchSettings savedSettings = Preferences.LoadSearch();
        private CancellationTokenSource search;
        private List<Shop> shops;
        private Reply lastReport;

        public MainWindow()
        {
            InitializeComponent();
            DarkTheme.IsChecked = ((App)Application.Current).IsDark;
            SelectSetting(PriceMode, savedSettings.Mode);
            SelectSetting(RequestInterval, savedSettings.IntervalMs);
            AutotradeCity.Text = savedSettings.AutotradeCity ?? "";
            EmexLocation.Text = savedSettings.EmexLocationId ?? "";
            ArmtekPickup.Text = savedSettings.ArmtekPickup ?? "";
            ArmtekRetailOrg.Text = savedSettings.ArmtekRetailOrg ?? "";
            MinWidth = Math.Min(MinWidth, SystemParameters.WorkArea.Width);
            MinHeight = Math.Min(MinHeight, SystemParameters.WorkArea.Height);
            Width = Math.Min(Width, SystemParameters.WorkArea.Width);
            Height = Math.Min(Height, SystemParameters.WorkArea.Height);
        }

        private async void OnLoaded(object sender, RoutedEventArgs e)
        {
            while (!lifetime.IsCancellationRequested)
            {
                try
                {
                    shops = (await Engine.Run(new { action = "catalogs" }, lifetime.Token)).Shops;
                    if (savedSettings.Suppliers != null)
                        foreach (var shop in shops) shop.Selected = savedSettings.Suppliers.Contains(shop.Id);
                    ShopChecks.ItemsSource = shops;
                    SetBusy(false);
                    StatusLine.Text = "Готово к поиску.";
                    VinBox.Focus();
                    return;
                }
                catch (OperationCanceledException) { return; }
                catch (Exception)
                {
                    if (MessageBox.Show(this, "Не удалось подготовить модуль поиска. Проверьте, что в профиле Windows есть место для программы. Повторить?",
                        "Запуск Vindex", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) { Close(); return; }
                }
            }
        }

        private void SetBusy(bool busy)
        {
            SearchButton.IsEnabled = AccountsButton.IsEnabled = SearchInputs.IsEnabled = CandidatePriceButton.IsEnabled = !busy;
            ExportButton.IsEnabled = !busy && lastReport != null;
            BusyBar.Visibility = busy ? Visibility.Visible : Visibility.Collapsed;
            CancelButton.Visibility = search != null ? Visibility.Visible : Visibility.Collapsed;
        }

        private void ToggleTheme(object sender, RoutedEventArgs e)
        {
            bool dark = DarkTheme.IsChecked == true;
            ((App)Application.Current).SetTheme(dark);
            if (!Preferences.SaveTheme(dark)) StatusLine.Text = "Тема изменена, но не удалось запомнить её для следующего запуска.";
        }

        private static void SelectSetting(ComboBox box, string value)
        {
            box.SelectedValue = value ?? "";
            if (box.SelectedIndex < 0) box.SelectedIndex = 0;
        }

        private SearchSettings ReadSettings()
        {
            var settings = new SearchSettings {
                Suppliers = shops.Where(s => s.Selected).Select(s => s.Id).ToArray(),
                Mode = (string)PriceMode.SelectedValue, IntervalMs = (string)RequestInterval.SelectedValue,
                AutotradeCity = AutotradeCity.Text.Trim().ToLowerInvariant(), EmexLocationId = EmexLocation.Text.Trim(),
                ArmtekPickup = ArmtekPickup.Text.Trim(), ArmtekRetailOrg = ArmtekRetailOrg.Text.Trim()
            };
            if (settings.Suppliers.Length == 0) { StatusLine.Text = "Отметьте хотя бы один магазин."; return null; }
            if (settings.AutotradeCity.Length > 0 && !Regex.IsMatch(settings.AutotradeCity, "^[a-z0-9-]+$"))
            {
                RegionSettings.IsExpanded = true; AutotradeCity.Focus();
                StatusLine.Text = "Введите код города из адреса Автотрейда, например moscow.";
                return null;
            }
            if (settings.EmexLocationId.Length > 0 && !Regex.IsMatch(settings.EmexLocationId, "^[1-9][0-9]*$"))
            {
                RegionSettings.IsExpanded = true; EmexLocation.Focus();
                StatusLine.Text = "Номер пункта выдачи Emex должен быть целым положительным числом.";
                return null;
            }
            return settings;
        }

        private void SaveSettings(object sender, RoutedEventArgs e)
        {
            var settings = ReadSettings();
            if (settings != null) StatusLine.Text = Preferences.SaveSearch(settings)
                ? "Настройки поиска сохранены." : "Не удалось сохранить настройки для следующего запуска.";
        }

        private bool CheckInput(bool byVin)
        {
            string error = null;
            Control field = null;
            if (byVin && !Regex.IsMatch(VinBox.Text.Trim(), "^[A-HJ-NPR-Z0-9]{17}$"))
            { field = VinBox; error = "Введите VIN: 17 латинских букв и цифр, без I, O и Q."; }
            else if (byVin && string.IsNullOrWhiteSpace(PartsBox.Text))
            { field = PartsBox; error = "Введите название хотя бы одной детали."; }
            else if (!byVin && string.IsNullOrWhiteSpace(BrandBox.Text))
            { field = BrandBox; error = "Введите бренд детали, например VAG."; }
            else if (!byVin && string.IsNullOrWhiteSpace(ArticleBox.Text))
            { field = ArticleBox; error = "Введите артикул детали."; }
            if (error == null) return true;
            StatusLine.Text = error;
            field?.Focus();
            return false;
        }

        private async void StartSearch(object sender, RoutedEventArgs e)
        {
            bool byVin = SearchKind.SelectedIndex == 0;
            if (search != null || !CheckInput(byVin)) return;
            var settings = ReadSettings();
            if (settings == null) return;
            Preferences.SaveSearch(settings);
            await RunSearch(new {
                action = "search", kind = byVin ? "vin" : "article", vin = VinBox.Text.Trim(),
                parts = Regex.Split(PartsBox.Text, @"\r\n|\r|\n"), brand = BrandBox.Text, article = ArticleBox.Text,
                mode = settings.Mode, suppliers = settings.Suppliers, intervalMs = settings.IntervalMs,
                autotradeCity = settings.AutotradeCity, emexLocationId = settings.EmexLocationId,
                armtekPickup = settings.ArmtekPickup, armtekRetailOrg = settings.ArmtekRetailOrg
            });
        }

        private async void QuoteCandidate(object sender, RoutedEventArgs e)
        {
            if (search != null || lastReport == null || !(ItemList.SelectedItem is Item item) || item.PriceAction == null) return;
            int partIndex = PartList.SelectedIndex;
            await RunSearch(new { action = "quoteCandidate", json = lastReport.Json, partIndex, itemKey = item.Key }, partIndex, item.Key);
        }

        private async Task RunSearch(object request, int partIndex = 0, string itemKey = null)
        {
            search = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
            SetBusy(true);
            StatusLine.Text = itemKey == null ? "Начинаем поиск…" : "Получаем цены по выбранному артикулу…";
            try
            {
                var result = await Engine.Run(request, search.Token, text => StatusLine.Text = text, choices =>
                {
                    var window = new VehicleWindow(choices) { Owner = this };
                    return window.ShowDialog() == true ? window.Choice : (int?)null;
                });
                search.Token.ThrowIfCancellationRequested();
                lastReport = result;
                ReportTitle.Text = result.View.Title;
                ReportSummary.Text = result.View.Summary;
                PartList.ItemsSource = result.View.Parts;
                PartList.SelectedIndex = partIndex;
                if (itemKey != null && PartList.SelectedItem is Part part)
                    ItemList.SelectedItem = part.Items.FirstOrDefault(i => i.Key == itemKey);
                ResultsTab.IsEnabled = true;
                ResultsTab.IsSelected = true;
                StatusLine.Text = itemKey == null ? "Поиск завершён. Выберите деталь, чтобы посмотреть предложения."
                    : "Поиск цен по выбранному артикулу завершён.";
            }
            catch (OperationCanceledException) { StatusLine.Text = "Поиск остановлен."; }
            catch (Exception err) { StatusLine.Text = err is UserError ? err.Message : "Не удалось выполнить поиск. Попробуйте ещё раз."; }
            finally { search.Dispose(); search = null; SetBusy(false); }
        }

        private void CancelSearch(object sender, RoutedEventArgs e) => search?.Cancel();
        private void OnClosed(object sender, EventArgs e) => lifetime.Cancel();

        private void PartChanged(object sender, SelectionChangedEventArgs e)
        {
            var part = PartList.SelectedItem as Part;
            PartTitle.Text = part?.Title;
            PartNote.Text = part?.Note;
            PartNote.Visibility = string.IsNullOrEmpty(part?.Note) ? Visibility.Collapsed : Visibility.Visible;
            ItemList.ItemsSource = part?.Items;
            ItemPicker.Visibility = part?.Items.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
            ItemList.SelectedIndex = part?.Items.Count > 0 ? 0 : -1;
            UpdateItem();
        }

        private void ItemChanged(object sender, SelectionChangedEventArgs e) => UpdateItem();
        private void UpdateItem()
        {
            var item = ItemList.SelectedItem as Item;
            CandidatePriceButton.Content = item?.PriceAction;
            CandidatePriceButton.Visibility = item?.PriceAction == null ? Visibility.Collapsed : Visibility.Visible;
            ItemDetail.Text = item?.Detail;
            BestPrice.Text = item?.Best;
            RepliesText.Text = item?.Replies;
            ShopReplies.Visibility = string.IsNullOrEmpty(item?.Replies) ? Visibility.Collapsed : Visibility.Visible;
            ShopReplies.IsExpanded = item?.Offers.Count == 0;
            SchemeButton.Visibility = string.IsNullOrEmpty(item?.Scheme) ? Visibility.Collapsed : Visibility.Visible;
            Offers.ItemsSource = item?.Offers;
            Offers.Visibility = item?.Offers.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
            OfferButton.Visibility = Offers.Visibility;
            OfferButton.IsEnabled = false;
        }

        private void OfferChanged(object sender, SelectionChangedEventArgs e) =>
            OfferButton.IsEnabled = !string.IsNullOrEmpty((Offers.SelectedItem as Offer)?.Url);

        private void OpenSite(string link)
        {
            if (!Uri.TryCreate(link, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps) return;
            try { Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true }); }
            catch (Exception) { StatusLine.Text = "Не удалось открыть ссылку в браузере Windows."; }
        }
        private void OpenOffer(object sender, RoutedEventArgs e) => OpenSite((Offers.SelectedItem as Offer)?.Url);
        private void OpenScheme(object sender, RoutedEventArgs e) => OpenSite((ItemList.SelectedItem as Item)?.Scheme);
        private void CopyArticle(object sender, RoutedEventArgs e)
        {
            if (!(ItemList.SelectedItem is Item item)) return;
            try { Clipboard.SetText(item.Article); StatusLine.Text = "Артикул скопирован: " + item.Article; }
            catch (System.Runtime.InteropServices.ExternalException) { StatusLine.Text = "Буфер обмена занят. Попробуйте ещё раз."; }
        }
        private void OpenAccounts(object sender, RoutedEventArgs e) => new AccountsWindow { Owner = this }.ShowDialog();

        private async void SaveReport(object sender, RoutedEventArgs e)
        {
            if (lastReport == null) return;
            var dialog = new SaveFileDialog {
                Title = "Сохранить отчёт", FileName = "Подбор запчастей " + DateTime.Now.ToString("yyyy-MM-dd HH-mm"),
                Filter = "Таблица для Excel (*.csv)|*.csv|Полный отчёт (*.json)|*.json",
                AddExtension = true, OverwritePrompt = true
            };
            if (dialog.ShowDialog(this) != true) return;
            var snapshot = lastReport.Json;
            bool replace = File.Exists(dialog.FileName);
            SetBusy(true);
            StatusLine.Text = "Сохраняем отчёт…";
            try
            {
                var extension = Path.GetExtension(dialog.FileName).ToLowerInvariant();
                bool csv = extension == ".csv" || (extension != ".json" && dialog.FilterIndex == 1);
                var text = csv
                    ? (await Engine.Run(new { action = "csv", json = snapshot }, lifetime.Token)).Text
                    : snapshot + Environment.NewLine;
                await Task.Run(() => WriteReport(dialog.FileName, text, replace));
                StatusLine.Text = "Отчёт сохранён: " + dialog.FileName;
            }
            catch (OperationCanceledException) { }
            catch (Exception) { StatusLine.Text = "Не удалось сохранить отчёт. Закройте файл в Excel или выберите другое имя."; }
            finally { SetBusy(false); }
        }

        private static void WriteReport(string path, string text, bool replace)
        {
            var temp = Path.Combine(Path.GetDirectoryName(path), Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                File.WriteAllText(temp, text, new UTF8Encoding(false));
                if (replace) File.Replace(temp, path, null);
                else File.Move(temp, path);
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }
    }
}
