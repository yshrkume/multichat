// The whole surface Swift sees of CEF. Everything runs on the main thread.
#import <Cocoa/Cocoa.h>

NS_ASSUME_NONNULL_BEGIN

typedef void (^MCEventHandler)(NSString *event, NSDictionary<NSString *, id> *info);

@interface MCApplication : NSApplication
@property(nonatomic, copy, nullable) dispatch_block_t onTerminate;
@end

@interface MCRuntime : NSObject
/// Loads the framework. Must run before any other call.
+ (BOOL)loadFramework;
@property(class, readonly) NSString *engine;
+ (BOOL)startWithRootPath:(NSString *)root
                 switches:(NSArray<NSString *> *)switches
             keychainItem:(NSString *)keychainItem
                      log:(BOOL)log
                debugPort:(int)debugPort
                    ready:(dispatch_block_t)ready;
/// Sends Chromium's notifications through UserNotifications. Call before `start`.
/// `handler` gets (event, userInfo, error): "notification", "notification-refused" or "notification-clicked".
+ (void)bridgeNotifications:(void (^)(NSString *event, NSDictionary *userInfo, NSString *_Nullable error))handler;
/// Does what a click on a delivered notification does, for tests.
+ (void)clickNotification:(NSString *)identifier;
+ (void)run;
+ (void)quit;
+ (void)shutdown;
@end

/// One service: its own CefRequestContext (profile) and one main browser.
@interface MCService : NSObject
@property(nonatomic, readonly) NSString *identifier;
/// The view CEF created, once it exists. Nil in Chrome style, which owns its window.
@property(nonatomic, readonly, nullable) NSView *view;
@property(nonatomic, readonly) BOOL open;
- (instancetype)initWithID:(NSString *)identifier
                       url:(NSString *)url
                 cachePath:(NSString *)cachePath
               chromeStyle:(BOOL)chromeStyle
        allowNotifications:(BOOL)allowNotifications
                   handler:(MCEventHandler)handler;
- (void)openInView:(nullable NSView *)parent bounds:(NSRect)bounds;
- (void)close;
- (void)focus:(BOOL)focused;
- (void)showChromeWindow:(BOOL)show;
@end

NS_ASSUME_NONNULL_END
