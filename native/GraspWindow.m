#import <AppKit/AppKit.h>

static BOOL IsBrowser(NSString *bundle) {
    for (NSString *browser in @[@"com.google.Chrome", @"org.chromium.Chromium",
        @"com.microsoft.edgemac", @"org.mozilla.firefox", @"com.brave.Browser", @"com.vivaldi.Vivaldi"]) {
        if ([bundle isEqualToString:browser] ||
            [bundle hasPrefix:[browser stringByAppendingString:@".app."]]) return YES;
    }
    return NO;
}

static BOOL IsSiteTitle(NSString *title) {
    return [title isEqualToString:@"GraspMemoEdu"] ||
        [title hasSuffix:@"· GraspMemoEdu"] || [title hasSuffix:@"| GraspMemoEdu"];
}

static BOOL SiteIsForeground(void) {
    NSRunningApplication *application = NSWorkspace.sharedWorkspace.frontmostApplication;
    if (!IsBrowser(application.bundleIdentifier)) return NO;
    if ([application.bundleIdentifier isEqualToString:@"com.google.Chrome"] ||
        [application.bundleIdentifier isEqualToString:@"com.microsoft.edgemac"]) return YES;
    // The screenshot permission already granted to the app also makes window
    // titles available. Only the frontmost browser window is considered.
    NSArray<NSDictionary *> *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    for (NSDictionary *window in windows) {
        if ([window[(__bridge NSString *)kCGWindowOwnerPID] intValue] != application.processIdentifier ||
            [window[(__bridge NSString *)kCGWindowLayer] intValue] != 0) continue;
        return IsSiteTitle(window[(__bridge NSString *)kCGWindowName]);
    }
    return NO;
}

int WatchGraspWindow(void) {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        // Closing the control pipe also stops the watcher after a parent crash.
        while (getchar() != EOF) {}
        exit(0);
    });
    int previous = -1;
    for (;;) {
        @autoreleasepool {
            int foreground = SiteIsForeground();
            if (foreground != previous) {
                printf("%d\n", foreground);
                fflush(stdout);
                previous = foreground;
            }
            [NSThread sleepForTimeInterval:0.15];
        }
    }
}

int TestGraspWindow(void) {
    return !(IsBrowser(@"com.google.Chrome") &&
        IsBrowser(@"com.google.Chrome.app.webapp") && !IsBrowser(@"org.example.Chrome") &&
        IsSiteTitle(@"GraspMemoEdu") && IsSiteTitle(@"复习 · 例题 · GraspMemoEdu") &&
        IsSiteTitle(@"Cards | GraspMemoEdu") && !IsSiteTitle(@"Other · GraspMemoEdu-Pages") &&
        !IsSiteTitle(@"GraspMemoEdu · Other") && !IsSiteTitle(nil));
}
