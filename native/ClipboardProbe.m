#import <AppKit/AppKit.h>
#import <CommonCrypto/CommonDigest.h>

int WatchGraspWindow(void);
int TestGraspWindow(void);

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 1;
        if (strcmp(argv[1], "--watch-grasp") == 0) return WatchGraspWindow();
        if (strcmp(argv[1], "--test-grasp-window") == 0) return TestGraspWindow();
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        NSInteger revision = board.changeCount;
        if (strcmp(argv[1], "--clipboard-sequence") == 0) {
            printf("%ld\n", (long)revision);
            return 0;
        }
        if (strcmp(argv[1], "--clipboard-snapshot") != 0) return 1;
        NSString *text = [board stringForType:NSPasteboardTypeString] ?: @"";
        if (revision != board.changeCount) return 1;
        if (text.length > 1048576) {
            printf("%ld -\n", (long)revision);
            return 0;
        }
        NSData *data = [[text stringByReplacingOccurrencesOfString:@"\r\n" withString:@"\n"]
            dataUsingEncoding:NSUTF8StringEncoding];
        unsigned char digest[CC_SHA256_DIGEST_LENGTH];
        CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
        printf("%ld ", (long)revision);
        for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; ++i) printf("%02x", digest[i]);
        printf("\n");
        return 0;
    }
}
