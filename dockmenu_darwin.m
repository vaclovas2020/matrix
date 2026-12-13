//go:build darwin

#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>

#include "_cgo_export.h"

// The Dock asks the app delegate for extra items each time it shows the app's menu, above
// the list of open windows that it adds itself. Wails' delegate has no such method, so
// installDockMenu adds one to its class. This file isn't built with ARC: what the menu is
// made of is autoreleased, as AppKit expects.
//
// The items are those of the File menu, in the same order. Keep the two in step: see
// appMenu in main.go and Attach in internal/menu.

static void matrixNewWindowClicked(id self, SEL _cmd, id sender) { matrixDockNewWindow(); }

static void matrixOpenLocalClicked(id self, SEL _cmd, id sender) { matrixDockOpenLocal(); }

static void matrixClearRecentClicked(id self, SEL _cmd, id sender) { matrixDockClearRecent(); }

static void matrixCloseWorkspaceClicked(id self, SEL _cmd, id sender) { matrixDockCloseWorkspace(); }

static void matrixCloseWindowClicked(id self, SEL _cmd, id sender) { matrixDockCloseWindow(); }

// The tag of an item in SSH Hosts or Recent Workspaces is its index in the list Go took
// for this menu.
static void matrixConnectHostClicked(id self, SEL _cmd, NSMenuItem *sender) {
    matrixDockConnectHost((int)sender.tag);
}

static void matrixOpenRecentClicked(id self, SEL _cmd, NSMenuItem *sender) {
    matrixDockOpenRecent((int)sender.tag);
}

static NSMenuItem *matrixItem(id target, NSString *title, SEL action) {
    NSMenuItem *item = [[[NSMenuItem alloc] initWithTitle:title action:action keyEquivalent:@""] autorelease];
    item.target = target;
    return item;
}

static NSMenuItem *matrixDisabled(NSString *title) {
    NSMenuItem *item = [[[NSMenuItem alloc] initWithTitle:title action:nil keyEquivalent:@""] autorelease];
    item.enabled = NO;
    return item;
}

static NSString *matrixString(char *s) {
    NSString *str = [NSString stringWithUTF8String:s];
    free(s);
    return str ?: @"";
}

// matrixSubmenu adds a submenu called title to menu, and returns the submenu.
static NSMenu *matrixSubmenu(NSMenu *menu, NSString *title) {
    NSMenu *sub = [[[NSMenu alloc] initWithTitle:title] autorelease];
    [sub setAutoenablesItems:NO];
    NSMenuItem *item = [[[NSMenuItem alloc] initWithTitle:title action:nil keyEquivalent:@""] autorelease];
    item.submenu = sub;
    [menu addItem:item];
    return sub;
}

static NSMenu *matrixDockMenu(id self, SEL _cmd, NSApplication *app) {
    NSMenu *menu = [[[NSMenu alloc] init] autorelease];
    [menu addItem:matrixItem(self, @"New Window", @selector(matrixNewWindow:))];

    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItem:matrixItem(self, @"Open File or Folder…", @selector(matrixOpenLocal:))];
    NSMenu *hosts = matrixSubmenu(menu, @"SSH Hosts");
    int hostCount = matrixDockHostCount();
    if (hostCount == 0) {
        [hosts addItem:matrixDisabled(@"No Hosts in ~/.ssh/config")];
    }
    for (int i = 0; i < hostCount; i++) {
        NSMenuItem *entry = matrixItem(self, matrixString(matrixDockHostLabel(i)), @selector(matrixConnectHost:));
        entry.tag = i;
        [hosts addItem:entry];
    }

    [menu addItem:[NSMenuItem separatorItem]];
    NSMenu *recent = matrixSubmenu(menu, @"Recent Workspaces");
    int recentCount = matrixDockRecentCount();
    if (recentCount == 0) {
        [recent addItem:matrixDisabled(@"No Recent Workspaces")];
    }
    for (int i = 0; i < recentCount; i++) {
        NSMenuItem *entry = matrixItem(self, matrixString(matrixDockRecentLabel(i)), @selector(matrixOpenRecent:));
        entry.tag = i;
        [recent addItem:entry];
    }
    if (recentCount > 0) {
        [recent addItem:[NSMenuItem separatorItem]];
        [recent addItem:matrixItem(self, @"Clear Recent Workspaces", @selector(matrixClearRecent:))];
    }

    [menu addItem:[NSMenuItem separatorItem]];
    [menu addItem:matrixItem(self, @"Close Workspace", @selector(matrixCloseWorkspace:))];
    [menu addItem:matrixItem(self, @"Close Window", @selector(matrixCloseWindow:))];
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
    class_addMethod(delegate, @selector(matrixOpenLocal:), (IMP)matrixOpenLocalClicked, "v@:@");
    class_addMethod(delegate, @selector(matrixConnectHost:), (IMP)matrixConnectHostClicked, "v@:@");
    class_addMethod(delegate, @selector(matrixOpenRecent:), (IMP)matrixOpenRecentClicked, "v@:@");
    class_addMethod(delegate, @selector(matrixClearRecent:), (IMP)matrixClearRecentClicked, "v@:@");
    class_addMethod(delegate, @selector(matrixCloseWorkspace:), (IMP)matrixCloseWorkspaceClicked, "v@:@");
    class_addMethod(delegate, @selector(matrixCloseWindow:), (IMP)matrixCloseWindowClicked, "v@:@");
    class_addMethod(delegate, @selector(applicationDockMenu:), (IMP)matrixDockMenu, "@@:@");
}
