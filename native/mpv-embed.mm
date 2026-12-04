/* Embedded mpv for Kinoir (macOS). libmpv opens its video window inside our own
   process, so we attach that window, borderless, as a child of the Kinoir window:
   it moves and resizes with it and never shows as a separate app.
   libmpv is loaded at runtime (dlopen) so a missing mpv is a clean failure the
   caller can fall back from. Only async mpv calls are made after init: a blocking
   call on the main thread can deadlock with mpv's window setup, which needs it. */
#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>
#include <dlfcn.h>
#include <node_api.h>
#include <mpv/client.h>
#include <string>
#include <vector>

static struct {
  mpv_handle *(*create)(void);
  int (*set_option_string)(mpv_handle *, const char *, const char *);
  int (*initialize)(mpv_handle *);
  int (*command_async)(mpv_handle *, uint64_t, const char **);
  int (*observe_property)(mpv_handle *, uint64_t, const char *, mpv_format);
  int (*unobserve_property)(mpv_handle *, uint64_t);
  void (*set_wakeup_callback)(mpv_handle *, void (*)(void *), void *);
  mpv_event *(*wait_event)(mpv_handle *, double);
  void (*terminate_destroy)(mpv_handle *);
} M;
static bool g_loaded = false;
static mpv_handle *g_mpv = NULL;
static NSWindow *g_parent = nil, *g_child = nil;
static NSArray *g_resizeObserver = nil, *g_childObserver = nil;
static double g_inset = 0, g_right = 0;   // strips left clear for Kinoir's bar (top) and side panel (right)
static bool g_pip = false;                // floating mini-player instead of filling the window
static napi_threadsafe_function g_tsfn = NULL;   // created once, never released
static bool g_attachedPending = false;
static napi_ref g_callback = NULL;
static NSString *const kTitlePrefix = @"kinoir-mpv-embed-";
static NSString *g_title = nil;
static uint64_t g_loadId = 0;
static int64_t g_entryId = -1;
static bool g_ready = false, g_hidden = false;
static napi_deferred g_stopDeferred = NULL;
static napi_ref g_stopPromise = NULL;

static void cmd(NSArray<NSString *> *args) {
  if (!g_mpv) return;
  std::vector<const char *> argv;
  for (NSString *a in args) argv.push_back(a.UTF8String);
  argv.push_back(NULL);
  M.command_async(g_mpv, 0, argv.data());               // mpv copies the arguments
}

static NSString *const kRotationPreference = @"KinoirVideoRotation";

static NSInteger savedRotation() {
  NSInteger degrees = [NSUserDefaults.standardUserDefaults integerForKey:kRotationPreference];
  return degrees == 90 || degrees == 180 || degrees == 270 ? degrees : 0;
}

static NSString *clockText(double t) {
  int s = (int)MAX(0, t);
  return s >= 3600 ? [NSString stringWithFormat:@"%d:%02d:%02d", s / 3600, s % 3600 / 60, s % 60]
                   : [NSString stringWithFormat:@"%d:%02d", s / 60, s % 60];
}

/* On-screen controls in the style of IINA: a floating blurred bar near the bottom
   (volume, skip, play, subtitles, picture-in-picture, next, and a seek row) plus a
   small title pill top-left. They are plain AppKit views added over mpv's video view,
   so they follow the window everywhere and fade out when the mouse rests. */
@interface KinoirControls : NSObject
@property(strong) NSVisualEffectView *bar, *top;
@property(strong) NSButton *play, *back10, *fwd10, *mute, *subs, *pip, *next, *close;
@property(strong) NSSlider *seek, *volume;
@property(strong) NSTextField *elapsed, *remaining, *title;
@property(strong) NSArray *tracks;
@property(strong) NSTimer *hideTimer;
@property(strong) id monitor, resizeObserver;
@property(weak) NSWindow *window;
@property BOOL dragging, menuOpen, hasNext;
@property NSUInteger visibility;
@property double duration;
@end

@implementation KinoirControls

- (NSVisualEffectView *)panel:(CGFloat)radius {
  NSVisualEffectView *v = [NSVisualEffectView new];
  v.material = NSVisualEffectMaterialHUDWindow;
  v.blendingMode = NSVisualEffectBlendingModeWithinWindow;
  v.state = NSVisualEffectStateActive;
  v.appearance = [NSAppearance appearanceNamed:NSAppearanceNameVibrantDark];
  v.wantsLayer = YES;
  v.layer.cornerRadius = radius;
  v.layer.masksToBounds = YES;
  return v;
}

- (NSImage *)symbol:(NSString *)name size:(CGFloat)pt {
  return [[NSImage imageWithSystemSymbolName:name accessibilityDescription:nil]
    imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:pt weight:NSFontWeightMedium]];
}

- (NSButton *)button:(NSString *)symbol size:(CGFloat)pt action:(SEL)action tip:(NSString *)tip in:(NSView *)parent {
  NSButton *b = [NSButton buttonWithImage:[self symbol:symbol size:pt] target:self action:action];
  b.bordered = NO;
  b.contentTintColor = NSColor.whiteColor;
  b.refusesFirstResponder = YES;                         // keys stay with the video
  b.toolTip = tip;
  [b setAccessibilityLabel:tip];
  [parent addSubview:b];
  return b;
}

- (NSTextField *)label:(NSTextAlignment)align in:(NSView *)parent {
  NSTextField *l = [NSTextField labelWithString:@"0:00"];
  l.font = [NSFont monospacedDigitSystemFontOfSize:11 weight:NSFontWeightRegular];
  l.textColor = [NSColor colorWithWhite:1 alpha:0.82];
  l.alignment = align;
  l.lineBreakMode = NSLineBreakByTruncatingTail;
  [parent addSubview:l];
  return l;
}

- (NSSlider *)slider:(SEL)action in:(NSView *)parent {
  NSSlider *s = [NSSlider sliderWithValue:0 minValue:0 maxValue:1 target:self action:action];
  s.controlSize = NSControlSizeSmall;
  s.continuous = YES;
  s.refusesFirstResponder = YES;
  [parent addSubview:s];
  return s;
}

- (void)installIn:(NSWindow *)w {
  self.window = w;
  NSView *root = w.contentView;
  self.bar = [self panel:12];
  self.top = [self panel:10];
  [root addSubview:self.bar positioned:NSWindowAbove relativeTo:nil];
  [root addSubview:self.top positioned:NSWindowAbove relativeTo:nil];

  self.mute = [self button:@"speaker.wave.2.fill" size:13 action:@selector(toggleMute:) tip:@"Mute" in:self.bar];
  self.volume = [self slider:@selector(volumeChanged:) in:self.bar];
  self.volume.maxValue = 100;
  self.back10 = [self button:@"gobackward.10" size:17 action:@selector(skipBack:) tip:@"Back 10 seconds" in:self.bar];
  self.play = [self button:@"pause.fill" size:22 action:@selector(togglePlay:) tip:@"Play or pause" in:self.bar];
  self.fwd10 = [self button:@"goforward.10" size:17 action:@selector(skipForward:) tip:@"Forward 10 seconds" in:self.bar];
  self.subs = [self button:@"gearshape" size:15 action:@selector(showSettings:) tip:@"Player settings: rotation, subtitles and audio" in:self.bar];
  self.pip = [self button:@"pip.enter" size:15 action:@selector(togglePip:) tip:@"Picture in picture" in:self.bar];
  self.next = [self button:@"forward.end.fill" size:15 action:@selector(playNext:) tip:@"Next episode" in:self.bar];
  self.elapsed = [self label:NSTextAlignmentLeft in:self.bar];
  self.remaining = [self label:NSTextAlignmentRight in:self.bar];
  self.seek = [self slider:@selector(seekChanged:) in:self.bar];

  self.close = [self button:@"chevron.left" size:14 action:@selector(goBack:) tip:@"Back to Kinoir" in:self.top];
  self.title = [self label:NSTextAlignmentLeft in:self.top];
  self.title.font = [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold];
  self.title.textColor = NSColor.whiteColor;
  self.title.stringValue = @"";

  [self layout];
  __weak KinoirControls *me = self;
  self.resizeObserver = [[NSNotificationCenter defaultCenter] addObserverForName:NSWindowDidResizeNotification
    object:w queue:nil usingBlock:^(NSNotification *) { [me layout]; }];
  w.acceptsMouseMovedEvents = YES;
  self.monitor = [NSEvent addLocalMonitorForEventsMatchingMask:
      NSEventMaskMouseMoved | NSEventMaskLeftMouseDown | NSEventMaskLeftMouseUp | NSEventMaskLeftMouseDragged | NSEventMaskScrollWheel
    handler:^NSEvent *(NSEvent *e) {
      if (e.type == NSEventTypeLeftMouseUp) me.dragging = NO;
      if (e.window == me.window) [me show];
      return e;
    }];
  [self show];
}

- (void)layout {
  NSRect b = self.window.contentView.bounds;
  CGFloat W = MIN(620, b.size.width - 24), cy = 44, cx = W / 2, pad = 14, x = W - pad;
  BOOL narrow = W < 440;
  self.bar.frame = NSMakeRect(round((b.size.width - W) / 2), MIN(40, round(b.size.height * 0.07)), W, 88);
  self.mute.frame = NSMakeRect(pad, cy, 28, 32);
  self.volume.frame = NSMakeRect(pad + 30, cy + 6, 84, 20);
  self.volume.hidden = narrow;
  self.play.frame = NSMakeRect(cx - 20, cy, 40, 32);
  self.back10.frame = NSMakeRect(cx - 20 - 46, cy, 38, 32);
  self.fwd10.frame = NSMakeRect(cx + 20 + 8, cy, 38, 32);
  self.next.hidden = !self.hasNext;
  for (NSButton *btn in @[self.next, self.pip, self.subs]) {
    if (btn.hidden) continue;
    x -= 32;
    btn.frame = NSMakeRect(x, cy, 32, 32);
  }
  self.elapsed.frame = NSMakeRect(pad, 14, 58, 16);
  self.remaining.frame = NSMakeRect(W - pad - 58, 14, 58, 16);
  self.seek.frame = NSMakeRect(pad + 62, 11, W - 2 * (pad + 62), 22);

  CGFloat titleW = MAX(60, MIN(MIN(440, b.size.width - 110), self.title.intrinsicContentSize.width + 4));
  self.top.frame = NSMakeRect(16, b.size.height - 16 - 36, 40 + titleW + 14, 36);
  self.close.frame = NSMakeRect(6, 2, 30, 32);
  self.title.frame = NSMakeRect(40, 9, titleW, 18);
}

// Visible on any mouse activity; fades after a pause unless the pointer rests on a panel.
- (void)show {
  self.visibility++;
  self.bar.hidden = self.top.hidden = NO;
  self.bar.animator.alphaValue = 1;
  self.top.animator.alphaValue = 1;
  [self.hideTimer invalidate];
  __weak KinoirControls *me = self;
  self.hideTimer = [NSTimer scheduledTimerWithTimeInterval:2.6 repeats:NO block:^(NSTimer *) { [me hideIfIdle]; }];
}

- (void)hideIfIdle {
  if (!(NSEvent.pressedMouseButtons & 1)) self.dragging = NO;
  NSPoint p = self.window.mouseLocationOutsideOfEventStream;
  if (self.dragging || self.menuOpen || NSPointInRect(p, self.bar.frame) || NSPointInRect(p, self.top.frame)) {
    [self show];
    return;
  }
  NSUInteger visibility = ++self.visibility;
  [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
    context.duration = 0.2;
    self.bar.animator.alphaValue = 0;
    self.top.animator.alphaValue = 0;
  } completionHandler:^{
    if (self.visibility == visibility) self.bar.hidden = self.top.hidden = YES;
  }];
  if (self.window.isKeyWindow && NSPointInRect(p, self.window.contentView.bounds))
    [NSCursor setHiddenUntilMouseMoves:YES];
}

- (void)remove {
  self.visibility++;
  [NSCursor setHiddenUntilMouseMoves:NO];
  [self.hideTimer invalidate];
  if (self.monitor) [NSEvent removeMonitor:self.monitor];
  if (self.resizeObserver) [[NSNotificationCenter defaultCenter] removeObserver:self.resizeObserver];
  self.monitor = nil; self.resizeObserver = nil;
  [self.bar removeFromSuperview];
  [self.top removeFromSuperview];
}

- (void)resetFile {
  self.dragging = NO;
  self.tracks = @[];
  self.duration = 0;
  self.seek.doubleValue = 0;
  self.seek.maxValue = 1;
  self.title.stringValue = @"";
  [self setTime:0];
}

- (void)togglePlay:(id)sender { cmd(@[@"cycle", @"pause"]); }
- (void)skipBack:(id)sender { cmd(@[@"seek", @"-10"]); }
- (void)skipForward:(id)sender { cmd(@[@"seek", @"10"]); }
- (void)toggleMute:(id)sender { cmd(@[@"cycle", @"mute"]); }
- (void)volumeChanged:(NSSlider *)s { cmd(@[@"set", @"volume", [NSString stringWithFormat:@"%.0f", s.doubleValue]]); }
- (void)togglePip:(id)sender { cmd(@[@"script-message", @"kinoir", @"pip"]); }
- (void)playNext:(id)sender { cmd(@[@"script-message", @"kinoir", @"next"]); }
- (void)goBack:(id)sender { cmd(@[@"script-message", @"kinoir", @"back"]); }
- (void)findSubtitles:(id)sender { cmd(@[@"script-message", @"kinoir", @"subs"]); }
- (void)pickTrack:(NSMenuItem *)item { cmd(@[@"set", item.representedObject[0], item.representedObject[1]]); }

- (void)seekChanged:(NSSlider *)s {
  NSEventType t = NSApp.currentEvent.type;
  self.dragging = t == NSEventTypeLeftMouseDown || t == NSEventTypeLeftMouseDragged;
  // Fast keyframe jumps while dragging, an exact seek on release.
  cmd(@[@"seek", [NSString stringWithFormat:@"%.2f", s.doubleValue], self.dragging ? @"absolute+keyframes" : @"absolute"]);
  [self setTime:s.doubleValue];
}

- (void)pickRotation:(NSMenuItem *)item {
  cmd(@[@"set", @"video-rotate", @(item.tag).stringValue]);
  [NSUserDefaults.standardUserDefaults setInteger:item.tag forKey:kRotationPreference];
}

- (void)showSettings:(NSButton *)sender {
  NSMenu *menu = [NSMenu new];
  menu.appearance = [NSAppearance appearanceNamed:NSAppearanceNameVibrantDark];
  menu.autoenablesItems = NO;
  NSMenuItem *rotation = [menu addItemWithTitle:@"Video rotation" action:nil keyEquivalent:@""];
  rotation.submenu = [[NSMenu alloc] initWithTitle:rotation.title];
  for (NSInteger degrees = 0; degrees < 360; degrees += 90) {
    NSString *label = degrees ? [NSString stringWithFormat:@"%ld° clockwise", (long)degrees] : @"0° (Original)";
    NSMenuItem *angle = [rotation.submenu addItemWithTitle:label action:@selector(pickRotation:) keyEquivalent:@""];
    angle.target = self;
    angle.tag = degrees;
    angle.state = degrees == savedRotation() ? NSControlStateValueOn : NSControlStateValueOff;
  }
  [menu addItem:NSMenuItem.separatorItem];
  BOOL anySub = NO;
  for (NSString *kind in @[@"sub", @"audio"]) {
    NSString *prop = [kind isEqualToString:@"sub"] ? @"sid" : @"aid";
    NSMenuItem *head = [menu addItemWithTitle:[kind isEqualToString:@"sub"] ? @"Subtitles" : @"Audio" action:nil keyEquivalent:@""];
    head.enabled = NO;
    NSMutableArray<NSMenuItem *> *items = [NSMutableArray array];
    for (NSDictionary *t in self.tracks) {
      if (![t isKindOfClass:NSDictionary.class] || ![t[@"type"] isEqual:kind]) continue;
      NSString *name = t[@"title"] ?: @"";
      NSString *lang = t[@"lang"] ?: @"";
      NSString *text = name.length && lang.length ? [NSString stringWithFormat:@"%@ (%@)", name, lang]
        : name.length ? name : lang.length ? lang.uppercaseString : [NSString stringWithFormat:@"Track %@", t[@"id"]];
      if ([t[@"external"] boolValue]) text = [text stringByAppendingString:@" — external"];
      NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:text action:@selector(pickTrack:) keyEquivalent:@""];
      item.target = self;
      item.representedObject = @[prop, [NSString stringWithFormat:@"%@", t[@"id"]]];
      item.state = [t[@"selected"] boolValue] ? NSControlStateValueOn : NSControlStateValueOff;
      if ([kind isEqualToString:@"sub"] && [t[@"selected"] boolValue]) anySub = YES;
      [items addObject:item];
    }
    if ([kind isEqualToString:@"sub"]) {
      NSMenuItem *off = [[NSMenuItem alloc] initWithTitle:@"Off" action:@selector(pickTrack:) keyEquivalent:@""];
      off.target = self;
      off.representedObject = @[@"sid", @"no"];
      off.state = anySub ? NSControlStateValueOff : NSControlStateValueOn;
      [menu addItem:off];
    }
    for (NSMenuItem *item in items) [menu addItem:item];
    if ([kind isEqualToString:@"sub"]) {
      NSMenuItem *find = [[NSMenuItem alloc] initWithTitle:@"Find Subtitles Online…" action:@selector(findSubtitles:) keyEquivalent:@""];
      find.target = self;
      [menu addItem:find];
      [menu addItem:NSMenuItem.separatorItem];
    }
  }
  self.menuOpen = YES;
  [menu popUpMenuPositioningItem:nil atLocation:NSMakePoint(0, sender.bounds.size.height + 6) inView:sender];
  self.menuOpen = NO;
  [self show];
}

- (void)setTime:(double)t {
  self.elapsed.stringValue = clockText(t);
  self.remaining.stringValue = self.duration > 0 ? [@"-" stringByAppendingString:clockText(self.duration - t)] : @"";
}

// mpv property changes -> the controls.
- (void)property:(const char *)name number:(double)v {
  if (!strcmp(name, "time-pos")) { if (!self.dragging) { self.seek.doubleValue = v; [self setTime:v]; } }
  else if (!strcmp(name, "duration")) { self.duration = v; self.seek.maxValue = MAX(1, v); }
  else if (!strcmp(name, "volume")) self.volume.doubleValue = v;
  else if (!strcmp(name, "pause")) self.play.image = [self symbol:v ? @"play.fill" : @"pause.fill" size:22];
  else if (!strcmp(name, "mute")) self.mute.image = [self symbol:v ? @"speaker.slash.fill" : @"speaker.wave.2.fill" size:13];
}

- (void)property:(const char *)name text:(const char *)text {
  NSString *value = [NSString stringWithUTF8String:text ?: ""] ?: @"";
  if (!strcmp(name, "media-title")) { self.title.stringValue = value; [self layout]; }
  else if (!strcmp(name, "track-list")) {
    id parsed = [NSJSONSerialization JSONObjectWithData:[value dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    self.tracks = [parsed isKindOfClass:NSArray.class] ? parsed : @[];
  }
}

@end

static KinoirControls *g_ui = nil;
static NSMutableDictionary *g_props = nil;   // latest mpv values, replayed into controls created later
static bool g_hasNext = false;

static bool loadLib(const std::vector<std::string> &paths) {
  if (g_loaded) return true;
  for (const auto &p : paths) {
    void *lib = dlopen(p.c_str(), RTLD_NOW | RTLD_LOCAL);
    if (!lib) continue;
#define SYM(field, name) (*(void **)(&M.field) = dlsym(lib, name))
    if (SYM(create, "mpv_create") && SYM(set_option_string, "mpv_set_option_string") &&
        SYM(initialize, "mpv_initialize") && SYM(command_async, "mpv_command_async") &&
        SYM(observe_property, "mpv_observe_property") && SYM(unobserve_property, "mpv_unobserve_property") &&
        SYM(set_wakeup_callback, "mpv_set_wakeup_callback") &&
        SYM(wait_event, "mpv_wait_event") && SYM(terminate_destroy, "mpv_terminate_destroy"))
      return g_loaded = true;
#undef SYM
  }
  return false;
}

static NSRect (*g_constrainFrame)(id, SEL, NSRect, NSScreen *) = NULL;
static NSRect constrainEmbeddedFrame(id window, SEL selector, NSRect frame, NSScreen *screen) {
  if (window == g_child && g_parent && !g_pip) return frame;
  return g_constrainFrame(window, selector, frame, screen);
}

static void allowEmbeddedFrame(NSWindow *window) {
  if (g_constrainFrame) return;
  // mpv's Swift window clamps even explicit frame changes below the menu bar.
  // Bypass that constraint only for our attached video; PiP keeps mpv's behavior.
  SEL selector = @selector(constrainFrameRect:toScreen:);
  Method method = class_getInstanceMethod(window.class, selector);
  g_constrainFrame = (NSRect (*)(id, SEL, NSRect, NSScreen *))method_getImplementation(method);
  class_replaceMethod(window.class, selector, (IMP)constrainEmbeddedFrame, method_getTypeEncoding(method));
}

// The video sits over the window's content.
static NSRect targetRect() {
  // Electron's simple fullscreen removes Titled but can retain a content-view offset.
  bool fullscreen = (g_parent.styleMask & NSWindowStyleMaskFullScreen) || !(g_parent.styleMask & NSWindowStyleMaskTitled);
  NSRect r = fullscreen ? g_parent.frame : [g_parent convertRectToScreen:
    [g_parent.contentView convertRect:g_parent.contentView.bounds toView:nil]];
  // Fullscreen is all video; windowed keeps Kinoir's bar visible above it.
  if (!fullscreen) r.size.height = MAX(100, r.size.height - g_inset);
  r.size.width = MAX(200, r.size.width - g_right);
  return r;
}

static void place() {
  static bool placing = false;
  if (!g_child || !g_parent || g_pip || placing) return;
  NSRect target = targetRect();
  if (!NSEqualRects(g_child.frame, target)) {
    placing = true;
    @try { [g_child setFrame:target display:YES]; }
    @finally { placing = false; }
  }
}

// Picture-in-picture: the video leaves the Kinoir window and floats, small, above
// every app and Space. Turning it off puts it back over the window.
static void applyPip() {
  if (!g_child || !g_parent) return;
  @try {
  if (g_pip) {
    if (g_child.parentWindow) [g_child.parentWindow removeChildWindow:g_child];
    g_child.level = NSFloatingWindowLevel;
    g_child.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    g_child.styleMask |= NSWindowStyleMaskResizable;
    NSRect v = (g_parent.screen ?: NSScreen.mainScreen).visibleFrame;
    [g_child setFrame:NSMakeRect(NSMaxX(v) - 504, NSMinY(v) + 24, 480, 270) display:YES animate:YES];
    [g_child orderFrontRegardless];
    g_ui.pip.image = [g_ui symbol:@"pip.exit" size:15];
  } else {
    g_ui.pip.image = [g_ui symbol:@"pip.enter" size:15];
    g_child.level = g_parent.level;
    g_child.collectionBehavior = NSWindowCollectionBehaviorFullScreenAuxiliary;
    g_child.styleMask &= ~NSWindowStyleMaskResizable;
    [g_child setFrame:targetRect() display:YES];
    [g_parent addChildWindow:g_child ordered:NSWindowAbove];
    [g_child makeKeyWindow];
  }
  } @catch (NSException *e) { NSLog(@"kinoir-mpv pip: %@", e); }   // never let AppKit take the app down
}

// Disable tabs before mpv creates a window, and detach any existing tab group.
static void disallowTabs(NSWindow *w) {
  w.tabbingMode = NSWindowTabbingModeDisallowed;
  if (w.tabGroup.windows.count > 1) [w.tabGroup removeWindow:w];
}

static void retireStrayWindows() {
  for (NSWindow *w in NSApp.windows)
    if (w != g_child && [w.title hasPrefix:kTitlePrefix]) {
      disallowTabs(w);
      [w orderOut:nil];
    }
}

static void attach() {
  if (!g_parent) return;
  NSWindow *previous = g_child;
  // mpv can replace its window or content view when the video output changes.
  if (g_child && ![g_child.title isEqualToString:g_title]) g_child = nil;
  if (!g_child) for (NSWindow *w in NSApp.windows)
    if (w != g_parent && [w.title isEqualToString:g_title]) { g_child = w; break; }
  if (!g_child) return;
  @try {
  allowEmbeddedFrame(g_child);
  disallowTabs(g_parent);
  disallowTabs(g_child);
  g_child.excludedFromWindowsMenu = YES;
  BOOL install = g_ui.window != g_child;
  if (install) {
    [g_ui remove];
    for (id observer in g_childObserver) [[NSNotificationCenter defaultCenter] removeObserver:observer];
    NSMutableArray *childObservers = [NSMutableArray array];
    for (NSString *name in @[NSWindowDidMoveNotification, NSWindowDidResizeNotification])
      [childObservers addObject:[[NSNotificationCenter defaultCenter] addObserverForName:name object:g_child queue:nil
        usingBlock:^(NSNotification *) { place(); }]];
    g_childObserver = childObservers;
    if (previous != g_child) {
      if (previous.parentWindow) [previous.parentWindow removeChildWindow:previous];
      [previous orderOut:nil];
    }
    g_ui = [KinoirControls new];
    g_ui.hasNext = g_hasNext;
    [g_ui installIn:g_child];
  }
  NSView *root = g_child.contentView;
  [root addSubview:g_ui.bar positioned:NSWindowAbove relativeTo:nil];
  [root addSubview:g_ui.top positioned:NSWindowAbove relativeTo:nil];
  if (!g_pip) {
    g_child.styleMask &= ~NSWindowStyleMaskResizable;
    g_child.level = g_parent.level;
    g_child.collectionBehavior = NSWindowCollectionBehaviorFullScreenAuxiliary;
    if (g_child.parentWindow != g_parent) {
      if (g_child.parentWindow) [g_child.parentWindow removeChildWindow:g_child];
      [g_parent addChildWindow:g_child ordered:NSWindowAbove];
    }
    place();
  } else if (install) applyPip();
  g_child.alphaValue = g_hidden ? 0 : 1;
  g_child.ignoresMouseEvents = g_hidden;
  if (!g_hidden && g_right <= 0) [g_child makeKeyAndOrderFront:nil];
  for (NSString *name in g_props) {
    id value = g_props[name];
    if ([value isKindOfClass:NSNumber.class]) [g_ui property:name.UTF8String number:[value doubleValue]];
    else [g_ui property:name.UTF8String text:[value UTF8String]];
  }
  if (!g_resizeObserver) {
    NSMutableArray *observers = [NSMutableArray array];
    for (NSString *name in @[NSWindowDidResizeNotification, NSWindowDidMoveNotification,
        NSWindowDidChangeScreenNotification, NSWindowDidEnterFullScreenNotification, NSWindowDidExitFullScreenNotification])
      [observers addObject:[[NSNotificationCenter defaultCenter] addObserverForName:name object:g_parent queue:nil
        usingBlock:^(NSNotification *) { place(); }]];
    g_resizeObserver = observers;
  }
  if (install) {
    g_attachedPending = true;
    napi_call_threadsafe_function(g_tsfn, NULL, napi_tsfn_nonblocking);
  }
  } @catch (NSException *e) { NSLog(@"kinoir-mpv attach: %@", e); }
}

// mpv names its window a moment after creating it, so look again for up to 5 s.
static void attachSoon(mpv_handle *session, int triesLeft) {
  if (g_mpv != session) return;                          // that movie was closed meanwhile
  attach();
  if (!g_child && triesLeft > 0)
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(),
      ^{ attachSoon(session, triesLeft - 1); });
}

static void setHidden(bool hidden) {
  g_hidden = hidden;
  if (hidden) [NSCursor setHiddenUntilMouseMoves:NO];
  if (!g_child) return;
  g_child.alphaValue = hidden ? 0 : 1;
  g_child.ignoresMouseEvents = hidden;
  if (hidden) [g_parent makeKeyWindow]; else if (!g_pip && g_right <= 0) [g_child makeKeyWindow];
}

static napi_value stop(napi_env env) {
  napi_value promise;
  if (g_stopPromise) {
    napi_get_reference_value(env, g_stopPromise, &promise);
    return promise;
  }
  napi_deferred deferred;
  napi_create_promise(env, &deferred, &promise);
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  g_attachedPending = false;
  g_ready = false;
  if (!g_mpv) {
    napi_resolve_deferred(env, deferred, undefined);
    return promise;
  }
  g_stopDeferred = deferred;
  napi_create_reference(env, promise, 1, &g_stopPromise);
  mpv_handle *h = g_mpv;
  g_mpv = NULL;
  M.set_wakeup_callback(h, NULL, NULL);
  for (id observer in g_resizeObserver) [[NSNotificationCenter defaultCenter] removeObserver:observer];
  for (id observer in g_childObserver) [[NSNotificationCenter defaultCenter] removeObserver:observer];
  g_resizeObserver = nil;
  g_childObserver = nil;
  @try {
    [g_ui remove];
    if (g_child) {
      if (g_child.parentWindow) [g_child.parentWindow removeChildWindow:g_child];
      [g_child orderOut:nil];
    }
    g_child = nil;
    retireStrayWindows();                                // including one that never got attached
  } @catch (NSException *e) { NSLog(@"kinoir-mpv stop: %@", e); }
  g_ui = nil;
  g_child = nil;
  g_props = nil;
  g_pip = false; g_right = 0; g_hidden = false; g_entryId = -1;
  if (g_parent) [g_parent makeKeyWindow];
  g_parent = nil;
  // Off the main thread: teardown closes mpv's window, which needs the main thread free.
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    M.terminate_destroy(h);
    dispatch_async(dispatch_get_main_queue(), ^{
      napi_handle_scope scope;
      napi_open_handle_scope(env, &scope);
      retireStrayWindows();
      napi_value done;
      napi_get_undefined(env, &done);
      napi_resolve_deferred(env, g_stopDeferred, done);
      g_stopDeferred = NULL;
      napi_delete_reference(env, g_stopPromise);
      g_stopPromise = NULL;
      napi_close_handle_scope(env, scope);
    });
  });
  return promise;
}

static void emit(napi_env env, const char *type, napi_value value) {
  if (!g_callback) return;
  napi_value cb, global, args[3], result;
  napi_get_reference_value(env, g_callback, &cb);
  napi_get_global(env, &global);
  napi_create_string_utf8(env, type, NAPI_AUTO_LENGTH, &args[0]);
  args[1] = value;
  if (!value) napi_get_undefined(env, &args[1]);
  napi_create_double(env, (double)g_loadId, &args[2]);
  if (napi_call_function(env, global, cb, 3, args, &result) == napi_pending_exception) {
    napi_value err; napi_get_and_clear_last_exception(env, &err);
  }
}

static void observeFile() {
  for (const char *name : {"time-pos", "duration"})
    M.observe_property(g_mpv, g_loadId, name, MPV_FORMAT_DOUBLE);
  for (const char *name : {"pause", "eof-reached"})
    M.observe_property(g_mpv, g_loadId, name, MPV_FORMAT_FLAG);
  for (const char *name : {"media-title", "track-list"})
    M.observe_property(g_mpv, g_loadId, name, MPV_FORMAT_STRING);
}

// File observations are registered only after FILE_LOADED. Old queued values
// retain their old observation ID, even when two episodes use the same path.
static void drain(napi_env env, napi_value, void *, void *) {
  if (!env) return;
  if (g_attachedPending) { g_attachedPending = false; emit(env, "attached", NULL); }
  while (g_mpv) {
    mpv_event *ev = M.wait_event(g_mpv, 0);
    if (ev->event_id == MPV_EVENT_NONE) break;
    napi_value v = NULL;
    if (ev->event_id == MPV_EVENT_START_FILE) {
      g_entryId = ((mpv_event_start_file *)ev->data)->playlist_entry_id;
    } else if (ev->event_id == MPV_EVENT_FILE_LOADED) {
      g_ready = true;
      observeFile();
      attachSoon(g_mpv, 50);
      emit(env, "file-loaded", NULL);
    } else if (ev->event_id == MPV_EVENT_VIDEO_RECONFIG) {
      attachSoon(g_mpv, 50);
    } else if (ev->event_id == MPV_EVENT_PROPERTY_CHANGE) {
      mpv_event_property *p = (mpv_event_property *)ev->data;
      if (!p->data || p->format == MPV_FORMAT_NONE) continue;
      if (ev->reply_userdata && (!g_ready || ev->reply_userdata != g_loadId)) continue;
      if (!g_props) g_props = [NSMutableDictionary dictionary];
      NSString *key = [NSString stringWithUTF8String:p->name];
      if (p->format == MPV_FORMAT_DOUBLE) {
        g_props[key] = @(*(double *)p->data);
        [g_ui property:p->name number:*(double *)p->data];
        napi_create_double(env, *(double *)p->data, &v);
      } else if (p->format == MPV_FORMAT_FLAG) {
        bool on = *(int *)p->data;
        if (on && !strcmp(p->name, "vo-configured")) attachSoon(g_mpv, 50);
        g_props[key] = @(on);
        [g_ui property:p->name number:on];
        napi_get_boolean(env, on, &v);
      } else {
        if (p->format == MPV_FORMAT_STRING) {
          g_props[key] = [NSString stringWithUTF8String:*(char **)p->data ?: ""] ?: @"";
          [g_ui property:p->name text:*(char **)p->data];
        }
        continue;
      }
      emit(env, p->name, v);
    } else if (ev->event_id == MPV_EVENT_CLIENT_MESSAGE) {
      mpv_event_client_message *m = (mpv_event_client_message *)ev->data;
      if (m->num_args < 2 || strcmp(m->args[0], "kinoir")) continue;
      napi_create_string_utf8(env, m->args[1], NAPI_AUTO_LENGTH, &v);
      emit(env, "message", v);
    } else if (ev->event_id == MPV_EVENT_COMMAND_REPLY) {
      if (ev->reply_userdata == g_loadId && ev->error < 0) emit(env, "error", NULL);
    } else if (ev->event_id == MPV_EVENT_END_FILE) {
      mpv_event_end_file *end = (mpv_event_end_file *)ev->data;
      if (end->playlist_entry_id == g_entryId && end->reason == MPV_END_FILE_REASON_ERROR)
        emit(env, "error", NULL);
    } else if (ev->event_id == MPV_EVENT_SHUTDOWN) {
      stop(env);
      emit(env, "shutdown", NULL);
    }
  }
}

static void wakeup(void *) { napi_call_threadsafe_function(g_tsfn, NULL, napi_tsfn_nonblocking); }

static std::string str(napi_env env, napi_value v) {
  size_t n = 0;
  if (napi_get_value_string_utf8(env, v, NULL, 0, &n) != napi_ok) return "";
  std::string s(n, '\0');
  napi_get_value_string_utf8(env, v, &s[0], n + 1, &n);
  return s;
}

static std::vector<std::string> strings(napi_env env, napi_value arr) {
  std::vector<std::string> out;
  uint32_t n = 0;
  napi_get_array_length(env, arr, &n);
  for (uint32_t i = 0; i < n; i++) { napi_value v; napi_get_element(env, arr, i, &v); out.push_back(str(env, v)); }
  return out;
}

static napi_value fail(napi_env env, const char *msg) { napi_throw_error(env, NULL, msg); return NULL; }

// start(libPaths, nativeWindowHandle, topInset, onEvent) — idempotent while a session is open.
static napi_value Start(napi_env env, napi_callback_info info) {
  size_t argc = 5; napi_value a[5];
  napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  if (argc < 4) return fail(env, "start(libPaths, handle, inset, onEvent, [options])");
  if (g_stopDeferred) return fail(env, "player is still stopping");
  [NSWindow setAllowsAutomaticWindowTabbing:NO];
  if (!loadLib(strings(env, a[0]))) return fail(env, "libmpv not found");
  if (g_callback) { napi_delete_reference(env, g_callback); g_callback = NULL; }
  napi_create_reference(env, a[3], 1, &g_callback);
  if (g_mpv) { attach(); setHidden(false); return NULL; }

  void *buf = NULL; size_t len = 0;
  if (napi_get_buffer_info(env, a[1], &buf, &len) != napi_ok || len < sizeof(void *))
    return fail(env, "bad window handle");
  NSView *view = (__bridge NSView *)(*(void **)buf);
  g_parent = view.window;
  if (!g_parent) return fail(env, "window is not on screen");
  disallowTabs(g_parent);
  napi_get_value_double(env, a[2], &g_inset);

  if (!g_tsfn) {
    napi_value name; napi_create_string_utf8(env, "kinoir-mpv", NAPI_AUTO_LENGTH, &name);
    if (napi_create_threadsafe_function(env, NULL, NULL, name, 0, 1, NULL, NULL, NULL, drain, &g_tsfn) != napi_ok)
      return fail(env, "could not create event channel");
    napi_unref_threadsafe_function(env, g_tsfn);       // never keeps the app alive
  }

  retireStrayWindows();
  g_title = [kTitlePrefix stringByAppendingString:NSUUID.UUID.UUIDString];
  mpv_handle *h = M.create();
  if (!h) return fail(env, "mpv_create failed");
  NSRect r = targetRect(), screen = (g_parent.screen ?: NSScreen.mainScreen).frame;
  NSString *geometry = [NSString stringWithFormat:@"%dx%d+%d+%d", (int)r.size.width, (int)r.size.height,
    (int)(r.origin.x - screen.origin.x), (int)(NSMaxY(screen) - NSMaxY(r))];
  NSString * __attribute__((objc_precise_lifetime)) rotation = @(savedRotation()).stringValue;
  const char *opts[][2] = {
    {"video-rotate", rotation.UTF8String}, {"title", g_title.UTF8String}, {"geometry", geometry.UTF8String},
    {"border", "no"}, {"keepaspect-window", "no"}, {"auto-window-resize", "no"}, {"window-dragging", "no"},
    {"idle", "yes"}, {"keep-open", "yes"}, {"force-window", "no"},
    {"osc", "no"}, {"input-default-bindings", "yes"}, {"input-vo-keyboard", "yes"},
    {"sub-auto", "fuzzy"}, {"hwdec", "auto-safe"}
  };
  for (auto &o : opts) M.set_option_string(h, o[0], o[1]);
  if (argc > 4) {                                        // extra "name=value" options from JS
    for (const auto &kv : strings(env, a[4])) {
      size_t eq = kv.find('=');
      if (eq != std::string::npos) M.set_option_string(h, kv.substr(0, eq).c_str(), kv.substr(eq + 1).c_str());
    }
  }
  if (const char *log = getenv("KINOIR_MPV_LOG")) M.set_option_string(h, "log-file", log);   // debugging aid
  if (M.initialize(h) < 0) { g_mpv = h; stop(env); return fail(env, "mpv_initialize failed"); }
  g_mpv = h;
  g_loadId = 0;
  g_ready = false;
  M.observe_property(h, 0, "vo-configured", MPV_FORMAT_FLAG);
  M.observe_property(h, 0, "mute", MPV_FORMAT_FLAG);
  M.observe_property(h, 0, "volume", MPV_FORMAT_DOUBLE);
  M.set_wakeup_callback(h, wakeup, NULL);
  return NULL;
}

static napi_value Command(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value a[2];
  napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  if (!g_mpv || argc < 1) return NULL;
  std::vector<std::string> args = strings(env, a[0]);
  bool loading = !args.empty() && args[0] == "loadfile";
  if (loading) {
    if (!g_ready && g_loadId) return fail(env, "previous file is still loading");
    double loadId = 0;
    if (argc < 2 || napi_get_value_double(env, a[1], &loadId) != napi_ok || loadId <= 0)
      return fail(env, "loadfile requires a load ID");
    if (g_loadId) M.unobserve_property(g_mpv, g_loadId);
    g_loadId = (uint64_t)loadId;
    g_entryId = -1;
    g_ready = false;
    [g_props removeObjectsForKeys:@[@"time-pos", @"duration", @"pause", @"eof-reached", @"media-title", @"track-list"]];
    [g_ui resetFile];
    g_right = 0;
    place();
  }
  std::vector<const char *> argv;
  for (auto &s : args) argv.push_back(s.c_str());
  argv.push_back(NULL);
  if (M.command_async(g_mpv, loading ? g_loadId : 0, argv.data()) < 0)
    return fail(env, "mpv rejected command");
  return NULL;
}

static napi_value Stop(napi_env env, napi_callback_info) { return stop(env); }
static napi_value Hide(napi_env, napi_callback_info) { if (g_mpv) { g_right = 0; place(); setHidden(true); } return NULL; }

// pip(on): float the video as a mini-player, or put it back over the window.
static napi_value Pip(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a[1];
  napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  bool on = false;
  if (argc) napi_get_value_bool(env, a[0], &on);
  if (g_mpv && on != g_pip) { g_pip = on; applyPip(); }
  return NULL;
}

// info(): debugging aid — where the video window is.
static napi_value Info(napi_env env, napi_callback_info) {
  NSString *out = !g_child ? @"no video window" : [NSString stringWithFormat:
    @"frame=%@ parentFrame=%@ attached=%d onActiveSpace=%d visible=%d level=%ld pip=%d parentFullscreen=%d key=%d childTabs=%lu parentTabs=%lu barHidden=%d topHidden=%d loadId=%llu ready=%d frameMatchesParent=%d parentStyle=%lu childStyle=%lu",
    NSStringFromRect(g_child.frame), NSStringFromRect(g_parent.frame), g_child.parentWindow == g_parent,
    g_child.isOnActiveSpace, g_child.isVisible, (long)g_child.level, g_pip,
    (g_parent.styleMask & NSWindowStyleMaskFullScreen) != 0, g_child.isKeyWindow,
    (unsigned long)g_child.tabGroup.windows.count, (unsigned long)g_parent.tabGroup.windows.count,
    g_ui.bar.hidden, g_ui.top.hidden, (unsigned long long)g_loadId, g_ready,
    NSEqualRects(g_child.frame, g_parent.frame), (unsigned long)g_parent.styleMask, (unsigned long)g_child.styleMask];
  NSMutableString *all = [NSMutableString stringWithFormat:@"%@ | windows:", out];
  for (NSWindow *w in NSApp.windows)
    [all appendFormat:@" [%@ '%@' %.0fx%.0f vis=%d]", NSStringFromClass(w.class), w.title, w.frame.size.width, w.frame.size.height, w.isVisible];
  napi_value v; napi_create_string_utf8(env, all.UTF8String, NAPI_AUTO_LENGTH, &v);
  return v;
}

// snapshot(path): debugging aid — draws the controls (not the video) to a PNG.
static napi_value Snapshot(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a[1];
  napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  if (!g_child || !argc) return NULL;
  [g_ui show];
  g_ui.bar.alphaValue = 1; g_ui.top.alphaValue = 1;
  NSView *v = g_child.contentView;
  NSBitmapImageRep *rep = [v bitmapImageRepForCachingDisplayInRect:v.bounds];
  [v cacheDisplayInRect:v.bounds toBitmapImageRep:rep];
  [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}]
    writeToFile:[NSString stringWithUTF8String:str(env, a[0]).c_str()] atomically:YES];
  return NULL;
}

// setNext(bool): show or hide the Next-episode button.
static napi_value SetNext(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a[1];
  napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  if (argc) napi_get_value_bool(env, a[0], &g_hasNext);
  if (g_ui) { g_ui.hasNext = g_hasNext; [g_ui layout]; }
  return NULL;
}

// setRight(px): keep a strip on the right clear for a Kinoir side panel (0 = none).
// While it is open the Kinoir window takes the keyboard so its search box can be typed in.
static napi_value SetRight(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a[1];
  napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  if (!g_mpv || !argc) return NULL;
  napi_get_value_double(env, a[0], &g_right);
  place();
  if (g_right > 0) [g_parent makeKeyWindow]; else if (g_child && !g_pip) [g_child makeKeyWindow];
  return NULL;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor props[] = {
    {"start", NULL, Start, NULL, NULL, NULL, napi_default, NULL},
    {"command", NULL, Command, NULL, NULL, NULL, napi_default, NULL},
    {"stop", NULL, Stop, NULL, NULL, NULL, napi_default, NULL},
    {"hide", NULL, Hide, NULL, NULL, NULL, napi_default, NULL},
    {"pip", NULL, Pip, NULL, NULL, NULL, napi_default, NULL},
    {"setRight", NULL, SetRight, NULL, NULL, NULL, napi_default, NULL},
    {"setNext", NULL, SetNext, NULL, NULL, NULL, napi_default, NULL},
    {"snapshot", NULL, Snapshot, NULL, NULL, NULL, napi_default, NULL},
    {"info", NULL, Info, NULL, NULL, NULL, napi_default, NULL}
  };
  napi_define_properties(env, exports, 9, props);
  return exports;
}
