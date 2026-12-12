//go:build darwin

#import <Cocoa/Cocoa.h>
#include <stdlib.h>

// showAboutPanel takes ownership of the strings. It may be called on any thread; the
// panel opens on the main one. An empty version leaves the one in Info.plist.
void showAboutPanel(char *version, char *build, char *credits) {
    NSString *v = [NSString stringWithUTF8String:version];
    NSString *b = [NSString stringWithUTF8String:build];
    NSString *c = [NSString stringWithUTF8String:credits];
    free(version);
    free(build);
    free(credits);
    dispatch_async(dispatch_get_main_queue(), ^{
        NSMutableParagraphStyle *style = [[NSMutableParagraphStyle alloc] init];
        style.alignment = NSTextAlignmentCenter;
        NSAttributedString *text = [[NSAttributedString alloc] initWithString:c attributes:@{
            NSFontAttributeName: [NSFont systemFontOfSize:[NSFont smallSystemFontSize]],
            NSForegroundColorAttributeName: [NSColor secondaryLabelColor],
            NSParagraphStyleAttributeName: style,
        }];
        [NSApp activateIgnoringOtherApps:YES];
        NSMutableDictionary *options = [NSMutableDictionary dictionaryWithDictionary:@{
            // Shown in brackets after the version. Info.plist's would repeat it: "1.0.0 (1.0.0)".
            NSAboutPanelOptionVersion: b,
            NSAboutPanelOptionCredits: text,
        }];
        if (v.length > 0) {
            options[NSAboutPanelOptionApplicationVersion] = v;
        }
        [NSApp orderFrontStandardAboutPanelWithOptions:options];
        [text release];
        [style release];
    });
}
