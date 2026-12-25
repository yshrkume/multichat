#import "Bridge.h"
#import <UserNotifications/UserNotifications.h>
#include <crt_externs.h>
#import <objc/runtime.h>
#include <atomic>

#include "include/cef_app.h"
#include "include/cef_application_mac.h"
#include "include/cef_browser.h"
#include "include/cef_client.h"
#include "include/cef_parser.h"
#include "include/cef_request_context.h"
#include "include/cef_version.h"
#include "include/wrapper/cef_library_loader.h"

@interface MCApplication () <CefAppProtocol> {
  BOOL _handlingSendEvent;
}
@end

@implementation MCApplication
- (BOOL)isHandlingSendEvent { return _handlingSendEvent; }
- (void)setHandlingSendEvent:(BOOL)value { _handlingSendEvent = value; }
- (void)sendEvent:(NSEvent *)event {
  CefScopedSendingEvent scoper;
  [super sendEvent:event];
}
- (void)terminate:(id)sender {
  if (self.onTerminate) self.onTerminate();
}
@end

static NSString *ToNS(const CefString &s) {
  return [NSString stringWithUTF8String:s.ToString().c_str()] ?: @"";
}

namespace {

class App : public CefApp, public CefBrowserProcessHandler {
 public:
  App(NSArray<NSString *> *switches, dispatch_block_t ready)
      : switches_(switches), ready_(ready) {}
  CefRefPtr<CefBrowserProcessHandler> GetBrowserProcessHandler() override { return this; }

  void OnBeforeCommandLineProcessing(const CefString &type,
                                     CefRefPtr<CefCommandLine> line) override {
    if (!type.empty()) return;
    for (NSString *s in switches_) {
      NSRange eq = [s rangeOfString:@"="];
      if (eq.location == NSNotFound) {
        line->AppendSwitch(s.UTF8String);
      } else {
        line->AppendSwitchWithValue([s substringToIndex:eq.location].UTF8String,
                                    [s substringFromIndex:eq.location + 1].UTF8String);
      }
    }
  }
  void OnContextInitialized() override { ready_(); }

 private:
  NSArray<NSString *> *switches_;
  dispatch_block_t ready_;
  IMPLEMENT_REFCOUNTING(App);
};

class Client : public CefClient,
               public CefLifeSpanHandler,
               public CefLoadHandler,
               public CefDisplayHandler,
               public CefRequestHandler,
               public CefResourceRequestHandler,
               public CefPermissionHandler,
               public CefDownloadHandler {
 public:
  Client(MCEventHandler handler, std::string host, NSString *downloads)
      : handler_([handler copy]), host_(std::move(host)), downloads_(downloads) {}

  CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return this; }
  CefRefPtr<CefLoadHandler> GetLoadHandler() override { return this; }
  CefRefPtr<CefDisplayHandler> GetDisplayHandler() override { return this; }
  CefRefPtr<CefRequestHandler> GetRequestHandler() override { return this; }
  CefRefPtr<CefPermissionHandler> GetPermissionHandler() override { return this; }
  CefRefPtr<CefDownloadHandler> GetDownloadHandler() override { return this; }

  CefRefPtr<CefBrowser> main() { return main_; }

  bool OnBeforePopup(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>, int, const CefString &url,
                     const CefString &, WindowOpenDisposition disposition, bool gesture,
                     const CefPopupFeatures &, CefWindowInfo &info, CefRefPtr<CefClient> &,
                     CefBrowserSettings &, CefRefPtr<CefDictionaryValue> &, bool *) override {
    // window.open with a size is a login or call popup and keeps its opener. Other
    // new windows that leave the service's site are links for the default browser.
    std::string text = url.ToString();
    bool web = text.starts_with("https://") || text.starts_with("http://");
    bool own = text.empty() || text == "about:blank" ||
               (web && (disposition == CEF_WOD_NEW_POPUP || SiteOf(HostOf(url)) == SiteOf(host_)));
    if (own && info.bounds.width == 0) info.bounds = CefRect(200, 120, 900, 700);
    Emit(own ? @"popup" : @"external",
         @{@"url" : ToNS(url), @"disposition" : @(disposition), @"gesture" : @(gesture)});
    return !own;
  }
  void OnAfterCreated(CefRefPtr<CefBrowser> b) override {
    if (!main_) {
      main_ = b;
      Emit(@"_created", @{});
    } else {
      Emit(@"popup-opened", @{@"alloy" : @(b->GetHost()->GetRuntimeStyle() == CEF_RUNTIME_STYLE_ALLOY)});
    }
  }
  // By default CEF closes the browser by closing the whole window it sits in, which here holds
  // the other services too. Taking just this view out of the window finishes the close instead.
  bool DoClose(CefRefPtr<CefBrowser> b) override {
    if (!Main(b) || b->GetHost()->GetRuntimeStyle() != CEF_RUNTIME_STYLE_ALLOY) return false;
    NSView *view = CAST_CEF_WINDOW_HANDLE_TO_NSVIEW(b->GetHost()->GetWindowHandle());
    Emit(@"_closing", @{});  // The shell lets go of a detached view here, so hold it first.
    dispatch_async(dispatch_get_main_queue(), ^{ [view removeFromSuperview]; });
    return true;
  }
  void OnBeforeClose(CefRefPtr<CefBrowser> b) override {
    if (!Main(b)) return Emit(@"popup-closed", @{});
    main_ = nullptr;
    Emit(@"_closed", @{});
  }

  void OnLoadEnd(CefRefPtr<CefBrowser> b, CefRefPtr<CefFrame> f, int status) override {
    if (Main(b) && f->IsMain()) Emit(@"loaded", @{@"status" : @(status), @"url" : ToNS(f->GetURL())});
  }
  void OnLoadError(CefRefPtr<CefBrowser> b, CefRefPtr<CefFrame> f, ErrorCode code,
                   const CefString &, const CefString &url) override {
    if (Main(b) && f->IsMain()) Emit(@"load-error", @{@"code" : @(code), @"url" : ToNS(url)});
  }
  void OnTitleChange(CefRefPtr<CefBrowser> b, const CefString &title) override {
    if (Main(b)) Emit(@"_title", @{@"title" : ToNS(title)});
  }

  void OnRenderProcessTerminated(CefRefPtr<CefBrowser> b, TerminationStatus status, int code,
                                 const CefString &error) override {
    if (!Main(b)) return;
    Emit(@"gone", @{@"reason" : [NSString stringWithFormat:@"status %d code %d %@", status, code, ToNS(error)]});
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 2), dispatch_get_main_queue(), ^{
      if (b->IsValid()) b->Reload();
    });
  }

  bool OnShowPermissionPrompt(CefRefPtr<CefBrowser>, uint64_t, const CefString &origin, uint32_t want,
                              CefRefPtr<CefPermissionPromptCallback> cb) override {
    Emit(@"permission", @{@"origin" : ToNS(origin), @"want" : @(want)});
    cb->Continue(IsMock(origin) ? CEF_PERMISSION_RESULT_ACCEPT : CEF_PERMISSION_RESULT_DENY);
    return true;
  }
  bool OnRequestMediaAccessPermission(CefRefPtr<CefBrowser> b, CefRefPtr<CefFrame>, const CefString &origin,
                                      uint32_t want, CefRefPtr<CefMediaAccessCallback> cb) override {
    Emit(@"media-access", @{@"origin" : ToNS(origin), @"want" : @(want)});
    if (b->GetHost()->GetRuntimeStyle() == CEF_RUNTIME_STYLE_CHROME) return false;  // Chrome asks by itself.
    IsMock(origin) ? cb->Continue(want) : cb->Cancel();
    return true;
  }

  bool OnBeforeDownload(CefRefPtr<CefBrowser>, CefRefPtr<CefDownloadItem>, const CefString &name,
                        CefRefPtr<CefBeforeDownloadCallback> cb) override {
    cb->Continue([downloads_ stringByAppendingPathComponent:ToNS(name)].UTF8String, false);
    return true;
  }
  void OnDownloadUpdated(CefRefPtr<CefBrowser>, CefRefPtr<CefDownloadItem> item,
                         CefRefPtr<CefDownloadItemCallback>) override {
    if (item->IsComplete()) {
      Emit(@"downloaded", @{@"path" : ToNS(item->GetFullPath()), @"bytes" : @(item->GetReceivedBytes())});
    }
  }

  // Watches the first navigation only, to report the User-Agent that is really sent.
  CefRefPtr<CefResourceRequestHandler> GetResourceRequestHandler(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>, CefRefPtr<CefRequest>,
                                                                 bool navigation, bool, const CefString &, bool &) override {
    return navigation && !agent_seen_.exchange(true) ? this : nullptr;
  }
  ReturnValue OnBeforeResourceLoad(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>, CefRefPtr<CefRequest> request,
                                   CefRefPtr<CefCallback>) override {
    NSString *agent = ToNS(request->GetHeaderByName("User-Agent"));
    dispatch_async(dispatch_get_main_queue(), ^{ Emit(@"agent", @{@"agent" : agent}); });
    return RV_CONTINUE;
  }

  // Nobody is there to ask in a prototype, so only the mock services on this Mac get what they want.
  static bool IsMock(const CefString &origin) {
    std::string host = HostOf(origin);
    return host == "127.0.0.1" || host == "localhost" || host.ends_with(".localhost");
  }
  // The last two labels: enough for google.com, slack.com and the like, wrong for co.jp.
  static std::string SiteOf(const std::string &host) {
    size_t dot = host.rfind('.');
    if (dot != std::string::npos && dot > 0) dot = host.rfind('.', dot - 1);
    return dot == std::string::npos ? host : host.substr(dot + 1);
  }
  static std::string HostOf(const CefString &url) {
    CefURLParts parts;
    return CefParseURL(url, parts) ? CefString(&parts.host).ToString() : "";
  }

 private:
  bool Main(CefRefPtr<CefBrowser> b) { return main_ && main_->IsSame(b); }
  void Emit(NSString *event, NSDictionary *info) { handler_(event, info); }

  MCEventHandler handler_;
  std::string host_;
  NSString *downloads_;
  std::atomic<bool> agent_seen_ = false;
  CefRefPtr<CefBrowser> main_;
  IMPLEMENT_REFCOUNTING(Client);
};

}  // namespace

// Chromium 156 still posts through the deprecated NSUserNotificationCenter. That raises a permission
// prompt at launch, reports nothing back, and stops working for good once the app itself uses
// UNUserNotificationCenter, because macOS refuses to mix the two for one bundle ID. So Chromium
// gets this stand-in instead of the real center. It has exactly the methods Chromium calls.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
@interface MCNotificationCenter : NSObject <UNUserNotificationCenterDelegate>
@property(weak) id<NSUserNotificationCenterDelegate> delegate;
@property(copy) void (^handler)(NSString *, NSDictionary *, NSString *);
@end
@implementation MCNotificationCenter {
  NSMutableDictionary<NSString *, NSUserNotification *> *_delivered;
}
+ (MCNotificationCenter *)shared {
  static MCNotificationCenter *center = [MCNotificationCenter new];
  return center;
}
- (instancetype)init {
  if ((self = [super init])) _delivered = [NSMutableDictionary new];
  return self;
}
- (NSArray *)deliveredNotifications { return _delivered.allValues; }
- (void)deliverNotification:(NSUserNotification *)n {
  UNMutableNotificationContent *content = [UNMutableNotificationContent new];
  content.title = n.title ?: @"";
  content.subtitle = n.subtitle ?: @"";
  content.body = n.informativeText ?: @"";
  _delivered[n.identifier] = n;
  UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:n.identifier content:content trigger:nil];
  [UNUserNotificationCenter.currentNotificationCenter addNotificationRequest:request withCompletionHandler:^(NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      self.handler(error ? @"notification-refused" : @"notification", n.userInfo, error.localizedDescription);
    });
  }];
}
- (void)removeDeliveredNotification:(NSUserNotification *)n {
  [_delivered removeObjectForKey:n.identifier];
  [UNUserNotificationCenter.currentNotificationCenter removeDeliveredNotificationsWithIdentifiers:@[ n.identifier ]];
}
- (void)removeAllDeliveredNotifications {
  [_delivered removeAllObjects];
  [UNUserNotificationCenter.currentNotificationCenter removeAllDeliveredNotifications];
}
- (void)click:(NSString *)identifier {
  NSUserNotification *n = _delivered[identifier];
  if (!n) return;
  self.handler(@"notification-clicked", n.userInfo, nil);
  [n setValue:@(NSUserNotificationActivationTypeContentsClicked) forKey:@"_activationType"];
  [self.delegate userNotificationCenter:(id)self didActivateNotification:n];
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
    didReceiveNotificationResponse:(UNNotificationResponse *)response
             withCompletionHandler:(void (^)(void))done {
  NSString *identifier = response.notification.request.identifier;
  dispatch_async(dispatch_get_main_queue(), ^{ [self click:identifier]; });
  done();
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))done {
  done(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList | UNNotificationPresentationOptionSound);
}
@end

// Chromium only asks for permission while a page is visible, so a service that has never
// been selected would stay silent. Allow the service's own origin up front.
class ContextHandler : public CefRequestContextHandler {
 public:
  ContextHandler(std::string url, bool allow) : url_(std::move(url)), allow_(allow) {}
  void OnRequestContextInitialized(CefRefPtr<CefRequestContext> context) override {
    if (!allow_ && !Client::IsMock(url_)) return;
    context->SetContentSetting(url_, url_, CEF_CONTENT_SETTING_TYPE_NOTIFICATIONS, CEF_CONTENT_SETTING_VALUE_ALLOW);
  }

 private:
  std::string url_;
  bool allow_;
  IMPLEMENT_REFCOUNTING(ContextHandler);
};

static CefScopedLibraryLoader *gLoader;

@implementation MCRuntime
+ (BOOL)loadFramework {
  gLoader = new CefScopedLibraryLoader;
  return gLoader->LoadInMain();
}
+ (NSString *)engine { return @CEF_VERSION; }
+ (BOOL)startWithRootPath:(NSString *)root
                 switches:(NSArray<NSString *> *)switches
             keychainItem:(NSString *)keychainItem
                      log:(BOOL)log
                debugPort:(int)debugPort
                    ready:(dispatch_block_t)ready {
  CefSettings settings;
  // Chrome's bootstrap would treat "--config <path>" as a page to open.
  settings.command_line_args_disabled = true;
  settings.remote_debugging_port = debugPort;
  settings.log_severity = log ? LOGSEVERITY_WARNING : LOGSEVERITY_DISABLE;
  CefString(&settings.root_cache_path) = root.UTF8String;
  CefString(&settings.cache_path) = [root stringByAppendingPathComponent:@"Default"].UTF8String;
  CefString(&settings.log_file) = [root stringByAppendingPathComponent:@"cef.log"].UTF8String;
  // Without a name of its own the key is "Chromium Safe Storage", shared with every CEF app,
  // and reading another app's item raises a keychain prompt.
  CefString(&settings.keychain_service_name) = keychainItem.UTF8String;
  CefString(&settings.keychain_account_name) = "Multichat Proto C";
  CefMainArgs args(*_NSGetArgc(), *_NSGetArgv());
  return CefInitialize(args, settings, new App(switches, ready), nullptr);
}
+ (void)bridgeNotifications:(void (^)(NSString *, NSDictionary *, NSString *))handler {
  MCNotificationCenter *center = MCNotificationCenter.shared;
  center.handler = handler;
  UNUserNotificationCenter.currentNotificationCenter.delegate = center;
  method_setImplementation(class_getClassMethod(NSUserNotificationCenter.class, @selector(defaultUserNotificationCenter)),
                           imp_implementationWithBlock(^id(id) { return center; }));
}
#pragma clang diagnostic pop
+ (void)clickNotification:(NSString *)identifier { [MCNotificationCenter.shared click:identifier]; }
+ (void)run { CefRunMessageLoop(); }
+ (void)quit { CefQuitMessageLoop(); }
+ (void)shutdown {
  CefShutdown();
  delete gLoader;
}
@end

@implementation MCService {
  NSString *_url;
  BOOL _chrome;
  CefRefPtr<Client> _client;
  CefRefPtr<CefRequestContext> _context;
}

- (instancetype)initWithID:(NSString *)identifier
                       url:(NSString *)url
                 cachePath:(NSString *)cachePath
               chromeStyle:(BOOL)chromeStyle
        allowNotifications:(BOOL)allowNotifications
                   handler:(MCEventHandler)handler {
  if ((self = [super init])) {
    _identifier = [identifier copy];
    _url = [url copy];
    _chrome = chromeStyle;
    CefRequestContextSettings settings;
    settings.persist_session_cookies = true;
    CefString(&settings.cache_path) = cachePath.UTF8String;
    _context = CefRequestContext::CreateContext(settings, new ContextHandler(url.UTF8String, allowNotifications));
    _client = new Client(handler, Client::HostOf(url.UTF8String),
                         [cachePath stringByAppendingPathComponent:@"Downloads"]);
  }
  return self;
}
- (BOOL)open { return _client->main() != nullptr; }
- (NSView *)view {
  if (_chrome || !_client->main()) return nil;
  return CAST_CEF_WINDOW_HANDLE_TO_NSVIEW(_client->main()->GetHost()->GetWindowHandle());
}
- (void)openInView:(NSView *)parent bounds:(NSRect)bounds {
  CefWindowInfo info;
  CefRect rect(bounds.origin.x, bounds.origin.y, bounds.size.width, bounds.size.height);
  if (_chrome) {
    info.runtime_style = CEF_RUNTIME_STYLE_CHROME;
    info.bounds = rect;
  } else {
    info.SetAsChild(CAST_NSVIEW_TO_CEF_WINDOW_HANDLE(parent), rect);
    info.runtime_style = CEF_RUNTIME_STYLE_ALLOY;
  }
  CefBrowserHost::CreateBrowser(info, _client, _url.UTF8String, CefBrowserSettings(), nullptr, _context);
}
- (void)close {
  if (_client->main()) _client->main()->GetHost()->CloseBrowser(true);
}
- (void)focus:(BOOL)focused {
  if (_client->main()) _client->main()->GetHost()->SetFocus(focused);
}
- (void)showChromeWindow:(BOOL)show {
  if (!_chrome || !_client->main()) return;
  NSWindow *w = CAST_CEF_WINDOW_HANDLE_TO_NSVIEW(_client->main()->GetHost()->GetWindowHandle()).window;
  show ? [w makeKeyAndOrderFront:nil] : [w orderOut:nil];
}
@end
