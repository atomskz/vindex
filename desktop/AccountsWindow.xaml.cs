using System;
using System.ComponentModel;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;

namespace Vindex
{
    public partial class AccountsWindow : Window
    {
        private readonly CancellationTokenSource lifetime = new CancellationTokenSource();
        private bool writing;
        public AccountsWindow()
        {
            InitializeComponent();
            Height = Math.Min(Height, SystemParameters.WorkArea.Height);
        }

        private async void OnLoaded(object sender, RoutedEventArgs e) =>
            await Execute(new { action = "accounts" }, null, "");
        private void OnClosed(object sender, EventArgs e) => lifetime.Cancel();
        protected override void OnClosing(CancelEventArgs e)
        {
            if (writing) e.Cancel = true;
            base.OnClosing(e);
        }

        private async Task Execute(object command, string id, string success)
        {
            writing = id != null;
            Form.IsEnabled = false;
            CloseButton.IsEnabled = !writing;
            Feedback.Text = "Обращаемся к хранилищу Windows…";
            try
            {
                var reply = await Engine.Run(command, lifetime.Token);
                ShopList.ItemsSource = reply.Shops;
                ShopList.SelectedValue = id ?? reply.Shops[0].Id;
                Feedback.Text = success;
            }
            catch (OperationCanceledException) { }
            catch (Exception err) { Feedback.Text = err is UserError ? err.Message : "Не удалось обратиться к хранилищу Windows."; }
            finally { writing = false; CloseButton.IsEnabled = true; Form.IsEnabled = ShopList.SelectedItem != null; }
        }

        private void ShopChanged(object sender, SelectionChangedEventArgs e)
        {
            LoginBox.Clear(); PasswordField.Clear(); Organization.Clear(); Buyer.Clear();
            var shop = ShopList.SelectedItem as Shop;
            if (shop == null) return;
            Feedback.Text = "";
            AccountState.Text = shop.Status;
            Fields.IsEnabled = SaveButton.IsEnabled = !shop.External;
            ForgetButton.IsEnabled = shop.Saved && !shop.External;
            ArmtekFields.Visibility = shop.Id == "armtek" ? Visibility.Visible : Visibility.Collapsed;
            LoginLabel.Content = shop.Id == "autopiter" ? "_Номер клиента (UserID)" : "_Логин";
            switch (shop.Id)
            {
                case "armtek": Instructions.Text = "Нужны данные веб-сервиса ARMTEK. Коды организации и покупателя указаны в договоре."; break;
                case "autopiter": Instructions.Text = "Введите номер клиента и пароль веб-сервиса Автопитера."; break;
                case "emex": Instructions.Text = "Введите данные веб-сервиса Emex для вашего договора."; break;
                case "autotrade": Instructions.Text = "Используйте email и пароль кабинета sklad.autotrade.su."; break;
                default: Instructions.Text = "Используйте логин (обычно телефон) и пароль личного кабинета."; break;
            }
        }

        private async void Save(object sender, RoutedEventArgs e)
        {
            var shop = (Shop)ShopList.SelectedItem;
            await Execute(new { action = "save", id = shop.Id, login = LoginBox.Text, password = PasswordField.Password,
                vkorg = Organization.Text, buyer = Buyer.Text }, shop.Id, "Сохранено. Вход будет проверен при поиске.");
        }

        private async void Forget(object sender, RoutedEventArgs e)
        {
            var shop = (Shop)ShopList.SelectedItem;
            if (MessageBox.Show(this, $"Удалить сохранённые данные для {shop.Name} с этого компьютера?", "Удаление данных",
                MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) == MessageBoxResult.Yes)
                await Execute(new { action = "forget", id = shop.Id }, shop.Id, "Данные удалены.");
        }
    }
}
