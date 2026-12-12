//go:build darwin

#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>

#include "_cgo_export.h"

// The Dock asks the app delegate for extra items each time it shows the app's menu, above
// the list of open windows that it adds itself. Wails' delegate has no such method, so
// installDockMenu adds one to its class. This file isn't built with ARC: what the menu is
// made of is autoreleased, as AppKit expects.

static void matrixNewWindowClicked(id self, SEL _cmd, id sender) {
    matrixDockNewWindow();
}

// The tag of an item in Recent Workspaces is its index in the list Go took for this menu.
static void matrixOpenRecentClicked(id self, SEL _cmd, NSMenuItem *sender) {
    matrixDockOpenRecent((int)sender.tag);
}

static NSMenu *matrixDockMenu(id self, SEL _cmd, NSApplication *app) {
    NSMenu *menu = [[[NSMenu alloc] init] autorelease];
    NSMenuItem *item = [[[NSMenuItem alloc] initWithTitle:@"New Window"
                                                   action:@selector(matrixNewWindow:)
                                            keyEquivalent:@""] autorelease];
    item.target = self;
    [menu addItem:item];

    NSMenu *recent = [[[NSMenu alloc] initWithTitle:@"Recent Workspaces"] autorelease];
    [recent setAutoenablesItems:NO];
    int count = matrixDockRecentCount();
    if (count == 0) {
        NSMenuItem *none = [[[NSMenuItem alloc] initWithTitle:@"No Recent Workspaces" action:nil keyEquivalent:@""] autorelease];
        none.enabled = NO;
        [recent addItem:none];
    }
    for (int i = 0; i < count; i++) {
        char *label = matrixDockRecentLabel(i);
        NSString *title = [NSString stringWithUTF8String:label];
        free(label);
        NSMenuItem *entry = [[[NSMenuItem alloc] initWithTitle:title ?: @""
                                                        action:@selector(matrixOpenRecent:)
                                                 keyEquivalent:@""] autorelease];
        entry.target = self;
        entry.tag = i;
        [recent addItem:entry];
    }
    NSMenuItem *recentItem = [[[NSMenuItem alloc] initWithTitle:@"Recent Workspaces" action:nil keyEquivalent:@""] autorelease];
    recentItem.submenu = recent;
    [menu addItem:recentItem];
    return menu;
}

// installDockMenu must run before the app starts: AppKit may check which methods the
// delegate has when it is set.
void installDockMenu(void) {
    Class delegate = NSClassFromString(@"AppDelegate");
    if (delegate == nil) {
        return;
    }
    class_addMethod(delegate, @selector(matrixNewWindow:), (IMP)matrixNewWindowClicked, "v@:@");
    class_addMethod(delegate, @selector(matrixOpenRecent:), (IMP)matrixOpenRecentClicked, "v@:@");
    class_addMethod(delegate, @selector(applicationDockMenu:), (IMP)matrixDockMenu, "@@:@");
}
