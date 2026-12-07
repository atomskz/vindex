using System.Windows;
using System.Windows.Controls;

namespace Vindex
{
    public partial class VehicleWindow : Window
    {
        internal VehicleWindow(string[] choices)
        {
            InitializeComponent();
            Choices.ItemsSource = choices;
        }
        internal int Choice => Choices.SelectedIndex + 1;
        private void Changed(object sender, SelectionChangedEventArgs e) => Confirm.IsEnabled = Choices.SelectedIndex >= 0;
        private void Accept(object sender, RoutedEventArgs e) { if (Choice > 0) DialogResult = true; }
    }
}
