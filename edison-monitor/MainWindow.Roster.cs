using System.ComponentModel;
using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace EdisonMonitor;

public partial class MainWindow
{
    private sealed record RosterPreferences(int Mode, bool Reversed, int Layout, bool Compact);
    private static string RosterSettingsPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "EdisonMonitor", "roster.json");
    private bool _rosterReverse, _restoringRoster, _rosterSortQueued;
    private readonly HashSet<string> _rosterChecked = new(StringComparer.Ordinal);

    private void RestoreRoster()
    {
        _restoringRoster = true;
        try
        {
            if (File.Exists(RosterSettingsPath) &&
                JsonSerializer.Deserialize<RosterPreferences>(File.ReadAllText(RosterSettingsPath)) is { } p)
            {
                SortCombo.SelectedIndex = p.Mode >= 0 && p.Mode < SortCombo.Items.Count ? p.Mode : 0;
                _rosterReverse = p.Reversed;
                RosterLayout.SelectedIndex = p.Layout >= 0 && p.Layout < RosterLayout.Items.Count ? p.Layout : 0;
                CompactGridToggle.IsChecked = p.Compact;
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
        {
            System.Diagnostics.Debug.WriteLine(e.Message);
        }
        finally { _restoringRoster = false; }
        ApplyRosterLayout();
        SetRosterIndicators();
        RefreshKpiCardHighlights();
    }

    private void SaveRoster()
    {
        if (!IsLoaded || _restoringRoster) return;
        try
        {
            var path = RosterSettingsPath;
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            var prefs = new RosterPreferences(SortCombo.SelectedIndex, _rosterReverse,
                RosterLayout.SelectedIndex, CompactGridToggle.IsChecked == true);
            File.WriteAllText(path, JsonSerializer.Serialize(prefs));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            System.Diagnostics.Debug.WriteLine(e.Message);
        }
    }

    private void RosterLayout_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (CharGrid == null || _restoringRoster) return;
        ApplyRosterLayout();
        SaveRoster();
    }

    private void ApplyRosterLayout()
    {
        int view = RosterLayout.SelectedIndex;
        RosterSpot.Visibility = RosterVitals.Visibility = view == 2 ? Visibility.Collapsed : Visibility.Visible;
        RosterExp.Visibility = RosterGold.Visibility = view == 1 ? Visibility.Collapsed : Visibility.Visible;
        RosterDevice.Visibility = view == 3 ? Visibility.Visible : Visibility.Collapsed;
        // After switching away from a wide layout the first non-frozen column must be visible.
        RosterScroll()?.ScrollToLeftEnd();
    }

    private ScrollViewer? RosterScroll()
    {
        if (!CharGrid.IsArrangeValid || VisualTreeHelper.GetChildrenCount(CharGrid) == 0) return null;
        return CharGrid.Template?.FindName("DG_ScrollViewer", CharGrid) as ScrollViewer;
    }

    private void SetRosterIndicators()
    {
        var mode = SortCombo.SelectedIndex;
        var descending = RosterDefaultDescending(mode) ^ _rosterReverse;
        SortDirectionBtn.Content = descending ? "↓" : "↑";
        SortDirectionBtn.ToolTip = (descending ? "目前為降冪，點擊切換升冪" : "目前為升冪，點擊切換降冪") + "。空值固定排在最後";
        var active = mode switch
        {
            12 => RosterName, 10 => RosterSpot, 9 => RosterState, 5 => RosterVitals,
            3 => RosterExp, 1 => RosterGold, _ => null
        };
        foreach (var col in CharGrid.Columns)
            col.SortDirection = col != active ? null :
                descending ? ListSortDirection.Descending : ListSortDirection.Ascending;
    }

    private void ApplyRosterSort()
    {
        SetRosterIndicators();
        RefreshKpiCardHighlights();
        RefreshGridView();
        RosterScroll()?.ScrollToTop();
        SaveRoster();
    }

    private void SortDirectionBtn_Click(object sender, RoutedEventArgs e)
    {
        if (SortCombo.SelectedIndex is 7 or 8)
        {
            SortCombo.SelectedIndex = SortCombo.SelectedIndex == 7 ? 8 : 7;
            return;
        }
        _rosterReverse = !_rosterReverse;
        ApplyRosterSort();
    }

    private void CharGrid_Sorting(object sender, DataGridSortingEventArgs e)
    {
        e.Handled = true;
        var col = e.Column;
        var mode = col == RosterName ? 12 : col == RosterState ? 9 : col == RosterSpot ? 10 :
                   col == RosterVitals ? 5 : col == RosterExp ? 3 : col == RosterGold ? 1 : -1;
        if (mode < 0) return;
        if (SortCombo.SelectedIndex != mode) SortCombo.SelectedIndex = mode;
        else SortDirectionBtn_Click(sender, new RoutedEventArgs());
    }

    // Reorder only after checkbox/shift-range and bulk selection have completed.
    private void QueueCheckedRosterSort()
    {
        if (SortCombo.SelectedIndex != 16 || _rosterSortQueued || _rosterChecked.SetEquals(_checkedKeys)) return;
        _rosterSortQueued = true;
        Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() =>
        {
            _rosterSortQueued = false;
            if (SortCombo.SelectedIndex == 16 && !_rosterChecked.SetEquals(_checkedKeys)) RefreshGridView();
        }));
    }
}

