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
+ (BOOL)startWithRootPath:(NSString *)root
                 switches:(NSArray<NSString *> *)switches
                debugPort:(int)debugPort
                    ready:(dispatch_block_t)ready;
/// Called when macOS has accepted or refused a notification Chromium handed it.
+ (void)observeNotifications:(void (^)(NSDictionary *userInfo, NSString *_Nullable error))handler;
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
                   handler:(MCEventHandler)handler;
- (void)openInView:(nullable NSView *)parent bounds:(NSRect)bounds;
- (void)close;
- (void)focus:(BOOL)focused;
- (void)showChromeWindow:(BOOL)show;
@end

NS_ASSUME_NONNULL_END
