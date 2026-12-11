//go:build darwin

#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>

#include "_cgo_export.h"

// The Dock asks the app delegate for extra items each time it shows the app's menu, above
// the list of open windows that it adds itself. Wails' delegate has no such method, so
// installDockMenu adds one to its class.

static void matrixNewWindowClicked(id self, SEL _cmd, id sender) {
    matrixDockNewWindow();
}

static NSMenu *matrixDockMenu(id self, SEL _cmd, NSApplication *app) {
    NSMenu *menu = [[NSMenu alloc] init];
    NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:@"New Window"
                                                  action:@selector(matrixNewWindow:)
                                           keyEquivalent:@""];
    item.target = self;
    [menu addItem:item];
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
    class_addMethod(delegate, @selector(applicationDockMenu:), (IMP)matrixDockMenu, "@@:@");
}
