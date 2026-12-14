using System;

internal static class TestGraspWindow
{
    private static int Main()
    {
        foreach (string name in new[] { "chrome", "msedge", "firefox", "Brave", "vivaldi" })
            if (!GraspWindow.IsBrowser(name)) throw new Exception(name);
        foreach (string name in new[] { "notepad", "AnnotationCapture", "chromedriver" })
            if (GraspWindow.IsBrowser(name)) throw new Exception(name);
        foreach (string text in new[] {
            "GraspMemoEdu - Google Chrome",
            "Math \u00b7 GraspMemoEdu - Profile 1 - Microsoft\u200b Edge",
            "Cards | GraspMemoEdu \u2014 Mozilla Firefox",
            "Course \u00b7 GraspMemoEdu", "GraspMemoEdu"
        }) if (!GraspWindow.IsSiteTitle(text)) throw new Exception(text);
        foreach (string text in new[] {
            "Search for GraspMemoEdu - Google Chrome", "GraspMemoEdu-Pages - Google Chrome",
            "GitHub - memoedu/GraspMemoEdu - Google Chrome", "NotGraspMemoEdu - Google Chrome",
            "GraspMemoEdu \u00b7 Discussion - Microsoft Edge", "Other - Google Chrome"
        }) if (GraspWindow.IsSiteTitle(text)) throw new Exception(text);
        Console.WriteLine("PASS Windows browser and title matching");
        return 0;
    }
}
