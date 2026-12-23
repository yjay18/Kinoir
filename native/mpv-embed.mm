/* Embedded mpv for Kinoir (macOS). libmpv opens its video window inside our own
   process, so we attach that window, borderless, as a child of the Kinoir window:
   it moves and resizes with it and never shows as a separate app.
   libmpv is loaded at runtime (dlopen) so a missing mpv is a clean failure the
   caller can fall back from. Only async mpv calls are made after init: a blocking
   call on the main thread can deadlock with mpv's window setup, which needs it. */
#import <Cocoa/Cocoa.h>
#import <MediaPlayer/MediaPlayer.h>
#import "PlayerSettings.h"
#import "PlayerNavigation.h"
#import "DisplayProfile.h"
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
static double g_right = 0;                // strip left clear for Kinoir's side panel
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

static NSMutableDictionary *g_props = nil;   // latest mpv values, available when controls are attached
static NSString *g_mediaFile = nil, *g_episode = nil, *g_shaderDirectory = nil;
static NSDictionary *g_series = nil;
static NSString *g_displayID = nil;
static unsigned g_flipMask = 0;
static void setPicture(NSString *key, NSNumber *value);
static NSString *clockText(double t) {
  int s = (int)MAX(0, t);
  return s >= 3600 ? [NSString stringWithFormat:@"%d:%02d:%02d", s / 3600, s % 3600 / 60, s % 60]
                   : [NSString stringWithFormat:@"%d:%02d", s / 60, s % 60];
}

@interface KinoirScanlines : NSView
@end
@implementation KinoirScanlines
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (void)drawRect:(NSRect)dirty {
  [[NSColor colorWithWhite:0 alpha:0.19] setFill];
  for (CGFloat y = 0; y < NSHeight(self.bounds); y += 3)
    NSRectFillUsingOperation(NSMakeRect(0,y,NSWidth(self.bounds),1),NSCompositingOperationSourceOver);
}
@end

@interface KinoirControls : NSObject <NSMenuDelegate>
@property(strong) KinoirScanlines *scanlines;
@property(strong) KinoirPlayerPanel *bar, *top, *preview;
@property(strong) KinoirPlayerSettings *settings;
@property(strong) NSButton *segment, *cut, *queue, *ask, *again, *play, *back10, *fwd10, *mute, *gear, *pip, *next, *close;
@property(strong) NSSlider *volume;
@property(strong) KinoirTimeline *seek;
@property(strong) NSPopUpButton *navigation;
@property(strong) NSTextField *elapsed, *remaining, *title, *episode, *previewLabel;
@property(strong) NSTextField *timecode, *stateLabel, *chapterTitle, *sourceLabel;
@property(strong) NSImageView *thumbnail;
@property(strong) NSTask *frameTask;
@property(strong) NSTimer *frameTimer;
@property NSInteger thumbnailSecond, subtitlePosition;
@property(strong) CAGradientLayer *shade;
@property(strong) NSTimer *hideTimer;
@property(strong) id monitor, resizeObserver;
@property(weak) NSWindow *window;
@property(weak) NSResponder *videoResponder;
@property BOOL dragging, hasNext, navigationDirty;
@property NSUInteger visibility;
@property double duration;
@end

@implementation KinoirControls

- (NSImage *)symbol:(NSString *)name size:(CGFloat)pt {
  NSImage *icon = [NSImage imageWithSystemSymbolName:name accessibilityDescription:nil]
    ?: [NSImage imageWithSystemSymbolName:@"circle" accessibilityDescription:nil];
  return [icon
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
  l.font = [NSFont monospacedDigitSystemFontOfSize:13 weight:NSFontWeightMedium];
  l.textColor = [NSColor colorWithWhite:1 alpha:0.82];
  l.alignment = align;
  l.lineBreakMode = NSLineBreakByTruncatingTail;
  [parent addSubview:l];
  return l;
}

- (NSSlider *)slider:(SEL)action in:(NSView *)parent {
  NSSlider *s = [NSSlider sliderWithValue:0 minValue:0 maxValue:1 target:self action:action];
  s.trackFillColor = KinoirPlayerAccent();
  s.continuous = YES;
  s.refusesFirstResponder = YES;
  [parent addSubview:s];
  return s;
}

- (void)installIn:(NSWindow *)w {
  self.window = w;
  NSView *root = w.contentView;
  self.scanlines = [[KinoirScanlines alloc] initWithFrame:root.bounds];
  self.scanlines.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  self.scanlines.hidden = YES;
  [root addSubview:self.scanlines positioned:NSWindowAbove relativeTo:nil];
  self.bar = [KinoirPlayerPanel new];
  self.top = [KinoirPlayerPanel new];
  [root addSubview:self.bar positioned:NSWindowAbove relativeTo:nil];
  [root addSubview:self.top positioned:NSWindowAbove relativeTo:nil];

  self.segment = [NSButton buttonWithTitle:@"" target:self action:@selector(skipSegment:)];
  self.segment.bordered = NO;
  self.segment.refusesFirstResponder = YES;
  self.segment.wantsLayer = YES;
  self.segment.layer.cornerRadius = 6;
  self.segment.layer.backgroundColor = KinoirPlayerAccent().CGColor;
  self.segment.font = [NSFont systemFontOfSize:14 weight:NSFontWeightSemibold];
  self.segment.contentTintColor = NSColor.blackColor;
  self.segment.toolTip = @"Skip this section (I)";
  self.segment.hidden = YES;
  [root addSubview:self.segment positioned:NSWindowAbove relativeTo:nil];
  self.mute = [self button:@"speaker.wave.2.fill" size:16 action:@selector(toggleMute:) tip:@"Mute or unmute" in:self.bar];
  self.volume = [self slider:@selector(volumeChanged:) in:self.bar];
  self.volume.maxValue = 100;
  self.volume.accessibilityLabel = @"Volume";
  self.back10 = [self button:@"gobackward.10" size:17 action:@selector(skipBack:) tip:@"Back 10 seconds" in:self.bar];
  self.play = [self button:@"pause.fill" size:22 action:@selector(togglePlay:) tip:@"Play or pause" in:self.bar];
  self.play.wantsLayer = YES;
  self.play.layer.cornerRadius = 21;
  self.play.layer.backgroundColor = [NSColor colorWithSRGBRed:0.98 green:0.96 blue:0.91 alpha:1].CGColor;
  self.play.contentTintColor = [NSColor colorWithWhite:0.11 alpha:1];
  self.fwd10 = [self button:@"goforward.10" size:17 action:@selector(skipForward:) tip:@"Forward 10 seconds" in:self.bar];
  self.cut = [self button:@"tv" size:17 action:@selector(cutAds:) tip:@"Cut to ads (B)" in:self.bar];
  self.cut.wantsLayer = YES;
  self.cut.layer.backgroundColor = KinoirPlayerAccent().CGColor;
  self.cut.contentTintColor = NSColor.blackColor;
  self.queue = [self button:@"timer" size:17 action:@selector(queueAds:) tip:@"Ad break in ten minutes or cancel (⌃B)" in:self.bar];
  self.ask = [self button:@"bubble.left" size:17 action:@selector(askFilm:) tip:@"Ask the film (A)" in:self.bar];
  self.again = [self button:@"arrow.counterclockwise" size:17 action:@selector(again:) tip:@"Replay the last line with subtitles (R)" in:self.bar];
  self.gear = [self button:@"gearshape" size:18 action:@selector(showSettings:) tip:@"Player settings" in:self.bar];
  self.pip = [self button:@"pip.enter" size:15 action:@selector(togglePip:) tip:@"Picture in picture" in:self.bar];
  self.next = [self button:@"forward.end.fill" size:15 action:@selector(playNext:) tip:@"Next episode" in:self.bar];
  self.elapsed = [self label:NSTextAlignmentLeft in:self.bar];
  self.remaining = [self label:NSTextAlignmentRight in:self.bar];
  self.seek = [KinoirTimeline sliderWithValue:0 minValue:0 maxValue:1 target:self action:@selector(seekChanged:)];
  self.seek.trackFillColor = KinoirPlayerAccent();
  self.seek.continuous = YES;
  self.seek.refusesFirstResponder = YES;
  self.seek.accessibilityLabel = @"Playback position";
  [self.bar addSubview:self.seek];
  self.preview = [KinoirPlayerPanel new];
  self.preview.layer.cornerRadius = 9;
  self.preview.hidden = YES;
  [root addSubview:self.preview];
  self.previewLabel = [self label:NSTextAlignmentCenter in:self.preview];
  self.previewLabel.accessibilityLabel = @"Seek preview";
  self.thumbnail = [NSImageView new];
  self.thumbnail.imageScaling = NSImageScaleProportionallyUpOrDown;
  [self.preview addSubview:self.thumbnail];
  self.thumbnailSecond = -1;
  self.shade = [CAGradientLayer layer];
  self.shade.colors = @[(id)[NSColor colorWithWhite:0 alpha:0.93].CGColor,
                        (id)[NSColor colorWithWhite:0 alpha:0.63].CGColor, (id)NSColor.clearColor.CGColor];
  self.shade.locations = @[@0, @0.52, @1];
  [self.bar.layer insertSublayer:self.shade atIndex:0];
  self.timecode = [self label:NSTextAlignmentLeft in:self.bar];
  self.timecode.accessibilityLabel = @"Paused time";
  self.timecode.textColor = [NSColor colorWithWhite:0.97 alpha:1];
  self.stateLabel = [self label:NSTextAlignmentLeft in:self.bar];
  self.stateLabel.font = [NSFont systemFontOfSize:11 weight:NSFontWeightSemibold];
  self.stateLabel.textColor = KinoirPlayerAccent();
  self.chapterTitle = [self label:NSTextAlignmentRight in:self.bar];
  self.chapterTitle.font = [NSFont systemFontOfSize:23 weight:NSFontWeightLight];
  self.sourceLabel = [self label:NSTextAlignmentRight in:self.bar];
  self.sourceLabel.accessibilityLabel = @"Source format";
  [self refreshLamp];
  self.close = [self button:@"chevron.left" size:14 action:@selector(goBack:) tip:@"Back to Kinoir" in:self.top];
  self.title = [self label:NSTextAlignmentLeft in:self.top];
  self.title.font = [NSFont systemFontOfSize:17 weight:NSFontWeightSemibold];
  self.title.textColor = NSColor.whiteColor;
  self.title.stringValue = @"";
  self.episode = [self label:NSTextAlignmentLeft in:self.top];
  self.episode.font = [NSFont systemFontOfSize:12 weight:NSFontWeightMedium];
  self.episode.textColor = KinoirPlayerAccent();
  self.navigation = [[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:YES];
  self.navigation.bordered = NO;
  self.navigation.refusesFirstResponder = YES;
  self.navigation.accessibilityLabel = self.navigation.toolTip = @"Episodes and chapters";
  [self.navigation addItemWithTitle:@""];
  self.navigation.itemArray.firstObject.image = [self symbol:@"list.bullet" size:17];
  self.navigation.imagePosition = NSImageOnly;
  ((NSPopUpButtonCell *)self.navigation.cell).arrowPosition = NSPopUpNoArrow;
  self.navigation.menu.delegate = self;
  [self.top addSubview:self.navigation];
  [self chaptersChanged];

  __weak KinoirControls *me = self;
  self.seek.hover = ^(NSEvent *event) {
    if (event) { [me show]; [me updatePreview:event.locationInWindow]; }
    else if (!me.dragging) [me hidePreview];
  };
  self.resizeObserver = [[NSNotificationCenter defaultCenter] addObserverForName:NSWindowDidResizeNotification
    object:w queue:nil usingBlock:^(NSNotification *) { [me layout]; }];
  w.acceptsMouseMovedEvents = YES;
  self.monitor = [NSEvent addLocalMonitorForEventsMatchingMask:
      NSEventMaskKeyDown | NSEventMaskMouseMoved | NSEventMaskLeftMouseDown | NSEventMaskLeftMouseUp | NSEventMaskLeftMouseDragged | NSEventMaskScrollWheel
    handler:^NSEvent *(NSEvent *e) {
      if (e.type == NSEventTypeLeftMouseUp) me.dragging = NO;
      if (e.window != me.window) return e;
      if (me.settings && e.type == NSEventTypeKeyDown && e.keyCode == 53) {
        [me closeSettings];
        return nil;
      }
      if (me.settings && e.type == NSEventTypeLeftMouseDown) {
        NSView *root = me.window.contentView;
        NSPoint p = [root convertPoint:e.locationInWindow fromView:nil];
        if (!NSPointInRect(p, me.settings.frame) && !NSPointInRect(p, [me.gear convertRect:me.gear.bounds toView:root]))
          [me closeSettings];
      }
      if (e.type != NSEventTypeKeyDown) [me show];
      return e;
    }];
  [self show];
}

- (void)refreshLamp {
  BOOL buffering = [g_props[@"paused-for-cache"] boolValue];
  BOOL expanded = !g_pip && NSWidth(self.window.contentView.bounds) >= 760 &&
    NSHeight(self.window.contentView.bounds) >= 470 && !self.settings && (buffering || [g_props[@"pause"] boolValue]);
  self.timecode.hidden = self.stateLabel.hidden = self.chapterTitle.hidden = self.sourceLabel.hidden = !expanded;
  self.elapsed.hidden = expanded;
  self.stateLabel.stringValue = buffering ? @"■   B U F F E R I N G" : @"■   P A U S E D";
  NSInteger chapter = [g_props[@"chapter"] ?: @(-1) integerValue];
  NSArray *chapters = self.seek.chapters;
  self.chapterTitle.stringValue = chapter >= 0 && chapter < (NSInteger)chapters.count
    ? KinoirChapterTitle(chapters[chapter], chapter) : @"";
  NSInteger width = [g_props[@"video-params/w"] integerValue], height = [g_props[@"video-params/h"] integerValue];
  NSString *gamma = g_props[@"video-params/gamma"];
  NSString *hdr = [gamma isEqual:@"pq"] ? @"  ·  HDR PQ" : [gamma isEqual:@"hlg"] ? @"  ·  HDR HLG" : @"";
  self.sourceLabel.stringValue = width && height
    ? [NSString stringWithFormat:@"Original   ·   %ld × %ld%@", (long)width, (long)height, hdr] : @"";
}

// Keep captions clear of Lamp's gradient and the enlarged pause clock.
- (void)placeSubtitles {
  CGFloat height = NSHeight(self.window.contentView.bounds);
  if (!height) return;
  CGFloat clear = self.timecode.hidden ? NSMaxY(self.bar.frame) - 25 : NSMaxY(self.stateLabel.frame);
  NSInteger position = self.bar.hidden ? 100 : MAX(55, 100 - ceil(100 * clear / height));
  if (self.subtitlePosition == position) return;
  self.subtitlePosition = position;
  cmd(@[@"set", @"sub-pos", @(position).stringValue]);
}

- (void)layout {
  NSRect b = self.window.contentView.bounds;
  BOOL compact = g_pip || NSWidth(b) < 630;
  CGFloat margin = compact ? 8 : 24;
  CGFloat w = MAX(1, NSWidth(b) - (compact ? 2 * margin : 0)), pad = compact ? 8 : round(w * 0.045);
  [self refreshLamp];
  CGFloat h = compact ? 78 : 104, button = compact ? 34 : 44;
  CGFloat y = compact ? 5 : 10, playSize = compact ? 34 : 44;
  if (!compact) {
    h = self.timecode.hidden ? 145 : MIN(340, round(NSHeight(b) * 0.42));
    y = 31;
  }
  self.bar.frame = NSMakeRect(round((NSWidth(b) - w) / 2), compact ? 8 : 0, w, h);
  self.segment.frame = NSMakeRect(NSWidth(b) - (compact ? 142 : 178),
    MIN(NSHeight(b) - 48, NSMaxY(self.bar.frame) + 10), compact ? 130 : 144, 38);
  self.bar.layer.borderWidth = compact ? 1 : 0;
  self.bar.layer.cornerRadius = compact ? 9 : 0;
  self.bar.layer.backgroundColor = [NSColor colorWithWhite:0.04 alpha:compact ? 0.86 : 0].CGColor;
  self.shade.hidden = compact;
  self.shade.frame = self.bar.bounds;
  CGFloat digits = MIN(w * 0.081, (h - 128) * 0.59);
  self.timecode.font = [NSFont monospacedDigitSystemFontOfSize:MAX(20, digits) weight:NSFontWeightUltraLight];
  self.timecode.frame = NSMakeRect(pad, 121, w * 0.52, MAX(30, digits * 1.24));
  self.stateLabel.frame = NSMakeRect(pad + 3, NSMaxY(self.timecode.frame), 220, 18);
  [self placeSubtitles];
  self.chapterTitle.frame = NSMakeRect(w * 0.56, 154, w * 0.44 - pad, 32);
  self.sourceLabel.frame = NSMakeRect(w * 0.56, 128, w * 0.44 - pad, 20);
  self.mute.hidden = w < 220;
  self.volume.hidden = compact;
  self.mute.frame = NSMakeRect(pad, y, button, playSize);
  self.volume.frame = NSMakeRect(pad + button, y + 9, 80, 26);

  CGFloat right = w - pad;
  self.next.hidden = !self.hasNext;
  BOOL nextLabel = !compact && w >= 650;
  self.next.title = nextLabel ? @"Next" : @"";
  self.next.imagePosition = nextLabel ? NSImageRight : NSImageOnly;
  self.next.font = [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold];
  for (NSButton *btn in @[self.gear, self.pip, self.next]) {
    if (btn.hidden) continue;
    CGFloat width = btn == self.next && nextLabel ? 70 : button;
    right -= width;
    btn.frame = NSMakeRect(right, y, width, playSize);
  }
  CGFloat left = pad + (self.mute.hidden ? 0 : button) + (compact ? 0 : 80);
  self.back10.hidden = self.fwd10.hidden = right - left < playSize + 2 * button;
  CGFloat side = self.back10.hidden ? 0 : button;
  CGFloat cx = round(MAX(left + side + playSize / 2, MIN(w / 2, right - side - playSize / 2)));
  self.play.frame = NSMakeRect(cx - playSize / 2, y, playSize, playSize);
  self.play.layer.cornerRadius = playSize / 2;
  self.back10.frame = NSMakeRect(NSMinX(self.play.frame) - side, y, side, playSize);
  self.fwd10.frame = NSMakeRect(NSMaxX(self.play.frame), y, side, playSize);

  if (!compact && w >= 760) {
    self.back10.frame = NSMakeRect(pad - 10, y, button, playSize);
    self.play.frame = NSMakeRect(pad + 40, y, playSize, playSize);
    self.fwd10.frame = NSMakeRect(pad + 90, y, button, playSize);
    self.mute.frame = NSMakeRect(right - 150, y, button, playSize);
    self.volume.frame = NSMakeRect(right - 108, y + 9, 86, 26);
  }
  BOOL extras = !compact && w >= 760;
  self.cut.hidden = self.queue.hidden = !extras;
  self.again.hidden = self.ask.hidden = !extras || w < 890;
  self.cut.frame = NSMakeRect(pad + 150, y, playSize, playSize);
  self.cut.layer.cornerRadius = playSize / 2;
  self.queue.frame = NSMakeRect(pad + 198, y, 35, playSize);
  self.again.frame = NSMakeRect(pad + 252, y, 38, playSize);
  self.ask.frame = NSMakeRect(pad + 297, y, 38, playSize);
  BOOL labels = w >= 1080;
  self.again.title = labels ? @" Say again" : @"";
  self.ask.title = labels ? @" Ask" : @"";
  self.again.imagePosition = self.ask.imagePosition = labels ? NSImageLeft : NSImageOnly;
  if (labels) {
    self.again.frame = NSMakeRect(pad + 254, y, 98, playSize);
    self.ask.frame = NSMakeRect(pad + 370, y, 67, playSize);
  }
  CGFloat timeW = compact ? 54 : 67, seekY = compact ? 44 : 88;
  self.elapsed.frame = NSMakeRect(pad, seekY + 3, timeW, 19);
  self.remaining.frame = NSMakeRect(w - pad - timeW, seekY + 3, timeW, 19);
  self.seek.frame = NSMakeRect(pad + timeW, seekY, MAX(1, w - 2 * (pad + timeW)), 24);

  if (!compact && w >= 760) {
    self.seek.frame = NSMakeRect(pad - 6, seekY, w - 2 * pad + 12, 24);
    self.elapsed.frame = NSMakeRect(right - 225, y + 22, 72, 20);
    self.remaining.frame = NSMakeRect(right - 225, y + 3, 72, 20);
  }
  self.episode.stringValue = g_episode ?: @"";
  self.episode.hidden = !self.episode.stringValue.length;
  self.navigation.hidden = ![g_series[@"seasons"] count] && !self.seek.chapters.count;
  CGFloat navW = self.navigation.hidden ? 0 : 38;
  CGFloat textW = MAX(self.title.intrinsicContentSize.width, self.episode.intrinsicContentSize.width);
  CGFloat topW = MIN(MAX(1, NSWidth(b) - 2 * margin), MIN(490, MAX(95, textW + 70 + navW)));
  CGFloat topH = self.episode.hidden ? 44 : 58;
  self.top.frame = NSMakeRect(margin, NSHeight(b) - margin - topH, topW, topH);
  self.close.frame = NSMakeRect(4, (topH - 38) / 2, 40, 38);
  self.title.frame = NSMakeRect(48, self.episode.hidden ? 11 : 27, MAX(1, topW - 60 - navW), 22);
  self.episode.frame = NSMakeRect(49, 9, MAX(1, topW - 61 - navW), 16);
  self.navigation.frame = NSMakeRect(topW - navW - 4, (topH - 34) / 2, navW, 34);
  [self hidePreview];

  if (self.settings) {
    CGFloat width = MIN(384, NSWidth(b) - 2 * margin);
    CGFloat bottom = NSMaxY(self.bar.frame) + 10;
    if (NSHeight(b) - bottom - margin < 220) bottom = margin;
    CGFloat height = MIN(316, NSHeight(b) - bottom - margin);
    self.settings.frame = NSMakeRect(MAX(margin, NSWidth(b) - margin - width), bottom, MAX(1, width), MAX(1, height));
  }
}

// Visible on any mouse activity; fades after a pause unless the pointer rests on a panel.
- (void)show {
  self.visibility++;
  self.bar.hidden = self.top.hidden = NO;
  [self placeSubtitles];
  self.bar.animator.alphaValue = 1;
  self.top.animator.alphaValue = 1;
  [self.hideTimer invalidate];
  __weak KinoirControls *me = self;
  self.hideTimer = [NSTimer scheduledTimerWithTimeInterval:2.6 repeats:NO block:^(NSTimer *) { [me hideIfIdle]; }];
}

- (void)hideIfIdle {
  if (!(NSEvent.pressedMouseButtons & 1)) self.dragging = NO;
  NSPoint p = self.window.mouseLocationOutsideOfEventStream;
  if ([g_props[@"pause"] boolValue] || [g_props[@"paused-for-cache"] boolValue]) return;
  if (self.dragging || self.settings || NSPointInRect(p, self.bar.frame) || NSPointInRect(p, self.top.frame)) {
    [self show];
    return;
  }
  NSUInteger visibility = ++self.visibility;
  self.preview.hidden = YES;
  [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
    context.duration = 0.2;
    self.bar.animator.alphaValue = 0;
    self.top.animator.alphaValue = 0;
  } completionHandler:^{
    if (self.visibility == visibility) {
      self.bar.hidden = self.top.hidden = YES;
      [self placeSubtitles];
    }
  }];
  if (self.window.isKeyWindow && NSPointInRect(p, self.window.contentView.bounds))
    [NSCursor setHiddenUntilMouseMoves:YES];
}

- (void)remove {
  [self closeSettings];
  self.visibility++;
  [NSCursor setHiddenUntilMouseMoves:NO];
  [self.hideTimer invalidate];
  [self hidePreview];
  if (self.monitor) [NSEvent removeMonitor:self.monitor];
  if (self.resizeObserver) [[NSNotificationCenter defaultCenter] removeObserver:self.resizeObserver];
  self.monitor = nil; self.resizeObserver = nil;
  [self.segment removeFromSuperview];
  [self.scanlines removeFromSuperview];
  [self.bar removeFromSuperview];
  [self.top removeFromSuperview];
  [self.preview removeFromSuperview];
}

- (void)resetFile {
  self.segment.hidden = YES;
  self.dragging = NO;
  [self closeSettings];
  self.duration = 0;
  self.seek.doubleValue = 0;
  self.seek.maxValue = 1;
  self.seek.bufferSeconds = 0;
  [self chaptersChanged];
  self.title.stringValue = @"";
  [self setTime:0];
  [self show];
}

- (void)skipSegment:(id)sender { cmd(@[@"script-message", @"kinoir", @"skip-segment"]); }
- (void)cutAds:(id)sender { cmd(@[@"script-message", @"kinoir", @"cut"]); }
- (void)queueAds:(id)sender { cmd(@[@"script-message", @"kinoir", @"queue"]); }
- (void)askFilm:(id)sender { cmd(@[@"script-message", @"kinoir", @"ask"]); }
- (void)again:(id)sender { cmd(@[@"script-message", @"kinoir", @"again"]); }
- (void)togglePlay:(id)sender { cmd(@[@"cycle", @"pause"]); }
- (void)skipBack:(id)sender { cmd(@[@"seek", @"-10"]); }
- (void)skipForward:(id)sender { cmd(@[@"seek", @"10"]); }
- (void)toggleMute:(id)sender { cmd(@[@"cycle", @"mute"]); }
- (void)volumeChanged:(NSSlider *)s { cmd(@[@"set", @"volume", [NSString stringWithFormat:@"%.0f", s.doubleValue]]); }
- (void)togglePip:(id)sender { cmd(@[@"script-message", @"kinoir", @"pip"]); }
- (void)playNext:(id)sender { cmd(@[@"script-message", @"kinoir", @"next"]); }
- (void)goBack:(id)sender { cmd(@[@"script-message", @"kinoir", @"back"]); }

- (void)chaptersChanged {
  self.seek.chapters = g_props[@"chapter-list"];
  self.seek.needsDisplay = YES;
  self.navigationDirty = YES;
  [self layout];
}

- (void)menuNeedsUpdate:(NSMenu *)menu {
  if (!self.navigationDirty) return;
  self.navigationDirty = NO;
  KinoirFillNavigation(menu, g_series, self.seek.chapters, [g_props[@"chapter"] ?: @(-1) integerValue],
                       g_loadId, self, @selector(navigate:));
}

- (void)navigate:(NSMenuItem *)item {
  NSArray *choice = item.representedObject;
  if (!g_ready || [choice.firstObject unsignedLongLongValue] != g_loadId) return;
  if (choice.count == 2) cmd(@[@"set", @"chapter", [choice[1] stringValue]]);
  if (choice.count == 3)
    cmd(@[@"script-message", @"kinoir", [NSString stringWithFormat:@"episode:%@:%@:%@", choice[0], choice[1], choice[2]]]);
}

- (void)hidePreview {
  self.preview.hidden = YES;
  [self.frameTimer invalidate];
  if (self.frameTask.running) [self.frameTask terminate];
  self.frameTask = nil;
  self.thumbnail.image = nil;
  self.thumbnailSecond = -1;
}

// A dwell issues one bounded decode. Never seek into a cloud file for a hover.
- (void)requestFrame:(NSInteger)second {
  if (self.thumbnailSecond == second || !g_mediaFile.isAbsolutePath || g_pip) return;
  NSString *file = g_mediaFile.stringByResolvingSymlinksInPath;
  if ([file containsString:@"/Library/CloudStorage/"] || [file containsString:@"/Mobile Documents/"]) return;
  NSString *bin = NSProcessInfo.processInfo.environment[@"FFMPEG_PATH"];
  if (!bin.length) return;
  [self.frameTimer invalidate];
  if (self.frameTask.running) [self.frameTask terminate];
  self.frameTask = nil;
  self.thumbnail.image = nil;
  self.thumbnailSecond = second;
  __weak KinoirControls *me = self;
  self.frameTimer = [NSTimer scheduledTimerWithTimeInterval:0.18 repeats:NO block:^(NSTimer *) {
    KinoirControls *ui = me;
    if (!ui || ui.preview.hidden || ui.thumbnailSecond != second) return;
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:bin];
    task.arguments = @[@"-nostdin", @"-loglevel", @"error", @"-ss", @(second).stringValue, @"-i", file,
                       @"-frames:v", @"1", @"-vf", @"scale=320:-2", @"-an", @"-f", @"image2pipe", @"-vcodec", @"mjpeg", @"-"];
    NSPipe *pipe = [NSPipe pipe];
    task.standardOutput = pipe;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    if (![task launchAndReturnError:nil]) return;
    ui.frameTask = task;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
      if (task.running) [task terminate];
    });
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
      NSData *data = pipe.fileHandleForReading.readDataToEndOfFile;
      dispatch_async(dispatch_get_main_queue(), ^{
        KinoirControls *current = me;
        if (!current || current.frameTask != task || current.preview.hidden || !data.length) return;
        current.thumbnail.image = [[NSImage alloc] initWithData:data];
        NSRect rect = current.preview.frame;
        rect.size.height = 129;
        current.preview.frame = rect;
        current.thumbnail.frame = NSMakeRect(5, 28, NSWidth(rect) - 10, 96);
      });
    });
  }];
}

- (void)updatePreview:(NSPoint)location {
  NSPoint p = [self.seek convertPoint:location fromView:nil];
  if (self.duration <= 0 || self.settings || (!self.dragging && !NSPointInRect(p, self.seek.bounds))) {
    [self hidePreview];
    return;
  }
  double time = [self.seek timeAtX:p.x];
  NSString *title = nil;
  for (NSInteger i = (NSInteger)self.seek.chapters.count - 1; i >= 0; --i) {
    NSDictionary *chapter = self.seek.chapters[i];
    if ([chapter[@"time"] doubleValue] > time) continue;
    title = KinoirChapterTitle(chapter, i);
    break;
  }
  self.previewLabel.stringValue = title ? [NSString stringWithFormat:@"%@  ·  %@", clockText(time), title] : clockText(time);
  NSView *root = self.window.contentView;
  [self requestFrame:(NSInteger)time];
  CGFloat width = MIN(MAX(182, self.previewLabel.intrinsicContentSize.width + 24), MAX(1, NSWidth(self.bar.frame)));
  CGFloat x = [root convertPoint:location fromView:nil].x - width / 2;
  self.preview.frame = NSMakeRect(MAX(NSMinX(self.bar.frame), MIN(x, NSMaxX(self.bar.frame) - width)),
                                  NSMinY(self.bar.frame) + NSMaxY(self.seek.frame) + 4, width, self.thumbnail.image ? 129 : 28);
  self.previewLabel.frame = NSMakeRect(9, 5, width - 18, 18);
  self.preview.hidden = NO;
}

- (void)seekChanged:(NSSlider *)s {
  NSEventType t = NSApp.currentEvent.type;
  self.dragging = t == NSEventTypeLeftMouseDown || t == NSEventTypeLeftMouseDragged;
  // Fast keyframe jumps while dragging, an exact seek on release.
  cmd(@[@"seek", [NSString stringWithFormat:@"%.2f", s.doubleValue], self.dragging ? @"absolute+keyframes" : @"absolute"]);
  [self setTime:s.doubleValue];
  if (self.dragging) [self updatePreview:NSApp.currentEvent.locationInWindow];
}

- (void)closeSettings {
  if (!self.settings) return;
  [self.settings removeFromSuperview];
  self.settings = nil;
  [self.window makeFirstResponder:self.videoResponder];
  self.videoResponder = nil;
  [self show];
}

- (void)showSettings:(id)sender {
  if (self.settings) { [self closeSettings]; return; }
  self.videoResponder = self.window.firstResponder;
  __weak KinoirControls *me = self;
  self.settings = [[KinoirPlayerSettings alloc] initWithProperties:g_props setPicture:^(NSString *key, NSNumber *value) { setPicture(key, value); }
    command:^(NSArray<NSString *> *args) { cmd(args); } dismiss:^{ [me closeSettings]; }];
  [self.window.contentView addSubview:self.settings positioned:NSWindowAbove relativeTo:nil];
  [self layout];
  [self.window makeFirstResponder:self.settings.initialKeyView];
  [self show];
}

- (void)setTime:(double)t {
  self.timecode.stringValue = self.elapsed.stringValue = clockText(t);
  self.remaining.stringValue = self.duration > 0 ? [@"-" stringByAppendingString:clockText(self.duration - t)] : @"";
}

// mpv property changes -> the controls.
- (void)property:(const char *)name number:(double)v {
  if (!strcmp(name, "time-pos")) { if (!self.dragging) { self.seek.doubleValue = v; [self setTime:v]; } }
  else if (!strcmp(name, "duration")) { self.duration = v; self.seek.maxValue = MAX(1, v); [self setTime:self.seek.doubleValue]; }
  else if (!strcmp(name, "chapter")) { self.navigationDirty = YES; [self refreshLamp]; }
  else if (!strcmp(name, "demuxer-cache-duration")) { self.seek.bufferSeconds = v; self.seek.needsDisplay = YES; }
  else if (!strncmp(name, "video-params/", 13)) [self refreshLamp];
  else if (!strcmp(name, "volume")) self.volume.doubleValue = v;
  else if (!strcmp(name, "pause") || !strcmp(name, "paused-for-cache")) {
    self.play.image = [self symbol:[g_props[@"pause"] boolValue] ? @"play.fill" : @"pause.fill" size:22];
    [self layout];
    [self show];
  }
  else if (!strcmp(name, "mute")) self.mute.image = [self symbol:v ? @"speaker.slash.fill" : @"speaker.wave.2.fill" size:16];
}

- (void)property:(const char *)name text:(const char *)text {
  NSString *value = [NSString stringWithUTF8String:text ?: ""] ?: @"";
  if (!strcmp(name, "video-params/gamma")) [self refreshLamp];
  if (!strcmp(name, "media-title")) { self.title.stringValue = value; [self layout]; }
}

@end

static KinoirControls *g_ui = nil;
static bool g_hasNext = false;

static NSMutableArray<NSArray *> *g_mediaTargets = nil;
static NSTimeInterval g_lastNowPlayingUpdate = 0;

static void bindMediaCommand(MPRemoteCommand *command, NSArray<NSString *> *args) {
  __weak NSArray *loadTargets = g_mediaTargets;
  id target = [command addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
    // macOS may deliver the command off the main thread, or during an episode switch.
    dispatch_async(dispatch_get_main_queue(), ^{
      if (loadTargets && loadTargets == g_mediaTargets) cmd(args);
    });
    return MPRemoteCommandHandlerStatusSuccess;
  }];
  [g_mediaTargets addObject:@[command, target]];
  command.enabled = YES;
}

static void clearNowPlaying() {
  if (!g_mediaTargets) return;
  for (NSArray *binding in g_mediaTargets) {
    MPRemoteCommand *command = binding[0];
    command.enabled = NO;
    [command removeTarget:binding[1]];
  }
  g_mediaTargets = nil;
  MPNowPlayingInfoCenter *center = MPNowPlayingInfoCenter.defaultCenter;
  center.playbackState = MPNowPlayingPlaybackStateStopped;
  center.nowPlayingInfo = nil;
}

static void updateNowPlaying(bool timeOnly = false) {
  if (!g_mediaTargets) return;
  BOOL paused = [g_props[@"pause"] boolValue];
  BOOL buffering = [g_props[@"paused-for-cache"] boolValue];
  NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
  if (timeOnly && !paused && !buffering && now - g_lastNowPlayingUpdate < 1) return;
  g_lastNowPlayingUpdate = now;
  NSString *title = g_props[@"media-title"];
  NSMutableDictionary *info = [@{
    MPMediaItemPropertyTitle: title.length ? title : @"Kinoir",
    MPNowPlayingInfoPropertyMediaType: @(MPNowPlayingInfoMediaTypeVideo),
    MPNowPlayingInfoPropertyElapsedPlaybackTime: @(MAX(0, [g_props[@"time-pos"] doubleValue])),
    MPNowPlayingInfoPropertyPlaybackRate: paused || buffering ? @0 : (g_props[@"speed"] ?: @1)
  } mutableCopy];
  if (g_episode.length) info[MPMediaItemPropertyArtist] = g_episode;
  if ([g_props[@"duration"] doubleValue] > 0) info[MPMediaItemPropertyPlaybackDuration] = g_props[@"duration"];
  MPNowPlayingInfoCenter *center = MPNowPlayingInfoCenter.defaultCenter;
  center.nowPlayingInfo = info;
  MPNowPlayingPlaybackState state = paused ? MPNowPlayingPlaybackStatePaused : MPNowPlayingPlaybackStatePlaying;
  if (center.playbackState != state) center.playbackState = state;
}

static void startNowPlaying() {
  if (g_mediaTargets) return;
  g_mediaTargets = [NSMutableArray array];
  MPRemoteCommandCenter *center = MPRemoteCommandCenter.sharedCommandCenter;
  bindMediaCommand(center.playCommand, @[@"set", @"pause", @"no"]);
  bindMediaCommand(center.pauseCommand, @[@"set", @"pause", @"yes"]);
  bindMediaCommand(center.togglePlayPauseCommand, @[@"cycle", @"pause"]);
  if (g_hasNext) bindMediaCommand(center.nextTrackCommand, @[@"script-message", @"kinoir", @"next", @(g_loadId).stringValue]);
  else center.nextTrackCommand.enabled = NO;
  updateNowPlaying();
}

// MAIN shaders run before mpv applies the file and display rotations.
static void applyFlips() {
  NSNumber *rotation = g_props[@"video-out-params/rotate"];
  if (!rotation || !g_shaderDirectory.length) return;
  NSDictionary *profile = g_props[@"display-profile"];
  bool sideways = rotation.integerValue % 180 != 0;
  unsigned mask = ([profile[@"horizontal"] boolValue] ? (sideways ? 2 : 1) : 0) |
                  ([profile[@"vertical"] boolValue] ? (sideways ? 1 : 2) : 0);
  for (unsigned bit : {1u, 2u}) {
    if (!((mask ^ g_flipMask) & bit)) continue;
    NSString *path = [g_shaderDirectory stringByAppendingPathComponent:bit == 1 ? @"flip-x.glsl" : @"flip-y.glsl"];
    cmd(@[@"change-list", @"glsl-shaders", (mask & bit) ? @"append" : @"remove", path]);
  }
  g_flipMask = mask;
}

static void syncDisplayProfile() {
  NSScreen *screen = (g_pip ? g_child.screen : g_parent.screen) ?: g_parent.screen;
  if (!screen) return;
  NSString *key = KinoirDisplayID(screen);
  if (g_props[@"display-profile"] && (g_displayID == key || [g_displayID isEqual:key])) return;
  g_displayID = key;
  NSDictionary *profile = KinoirDisplayProfile(NSUserDefaults.standardUserDefaults, key);
  g_props[@"display-name"] = screen.localizedName;
  g_props[@"display-profile"] = profile;
  for (NSString *property in @[@"video-rotate", @"panscan"])
    cmd(@[@"set", property, [profile[property] stringValue] ?: @"0"]);
  applyFlips();
  [g_ui.settings refreshProperty:@"display-profile"];
}

static void setPicture(NSString *key, NSNumber *value) {
  syncDisplayProfile();
  NSMutableDictionary *profile = [g_props[@"display-profile"] mutableCopy] ?: [NSMutableDictionary dictionary];
  profile[key] = value;
  g_props[@"display-profile"] = profile;
  KinoirSaveDisplayProfile(NSUserDefaults.standardUserDefaults, g_displayID, profile);
  if ([key isEqual:@"video-rotate"] || [key isEqual:@"panscan"]) cmd(@[@"set", key, value.stringValue]);
  else applyFlips();
  [g_ui.settings refreshProperty:@"display-profile"];
}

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
  if (window == g_child && g_parent) {
    if (!g_pip) return frame;
    NSPoint center = NSMakePoint(NSMidX(frame), NSMidY(frame));
    for (NSScreen *display in NSScreen.screens) {
      if (!NSPointInRect(center, display.frame)) continue;
      screen = display;   // constrain the drag on the destination display
      break;
    }
  }
  return g_constrainFrame(window, selector, frame, screen);
}

static void allowEmbeddedFrame(NSWindow *window) {
  if (g_constrainFrame) return;
  // mpv's Swift window constrains even explicit window moves and fullscreen placement.
  SEL selector = @selector(constrainFrameRect:toScreen:);
  Method method = class_getInstanceMethod(window.class, selector);
  g_constrainFrame = (NSRect (*)(id, SEL, NSRect, NSScreen *))method_getImplementation(method);
  class_replaceMethod(window.class, selector, (IMP)constrainEmbeddedFrame, method_getTypeEncoding(method));
}

// The video fills the window: all of it in full screen, otherwise what is below its title bar.
static NSRect targetRect() {
  // Electron's simple fullscreen removes Titled but can retain a content-view offset.
  bool fullscreen = (g_parent.styleMask & NSWindowStyleMaskFullScreen) || !(g_parent.styleMask & NSWindowStyleMaskTitled);
  NSRect r = fullscreen ? g_parent.frame : [g_parent convertRectToScreen:g_parent.contentLayoutRect];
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
  [g_ui closeSettings];
  if (g_pip) {
    if (g_child.parentWindow) [g_child.parentWindow removeChildWindow:g_child];
    g_child.level = NSFloatingWindowLevel;
    g_child.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    g_child.styleMask |= NSWindowStyleMaskResizable;
    NSRect v = (g_parent.screen ?: NSScreen.mainScreen).visibleFrame;
    [g_child setFrame:NSMakeRect(NSMaxX(v) - 504, NSMinY(v) + 24, 480, 270) display:YES];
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
  syncDisplayProfile();
  [g_ui layout];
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
    [childObservers addObject:[[NSNotificationCenter defaultCenter] addObserverForName:NSWindowDidChangeScreenNotification
      object:g_child queue:nil usingBlock:^(NSNotification *) { if (g_pip) syncDisplayProfile(); }]];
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
  if (g_ui.settings) [root addSubview:g_ui.settings positioned:NSWindowAbove relativeTo:nil];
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
  if (!g_hidden && g_right <= 0 && !g_ui.settings) [g_child makeKeyAndOrderFront:nil];
  for (NSString *name in g_props) {
    id value = g_props[name];
    if ([value isKindOfClass:NSNumber.class]) [g_ui property:name.UTF8String number:[value doubleValue]];
    else if ([value isKindOfClass:NSString.class]) [g_ui property:name.UTF8String text:[value UTF8String]];
  }
  if (!g_resizeObserver) {
    NSMutableArray *observers = [NSMutableArray array];
    for (NSString *name in @[NSWindowDidResizeNotification, NSWindowDidMoveNotification,
        NSWindowDidChangeScreenNotification, NSWindowDidEnterFullScreenNotification, NSWindowDidExitFullScreenNotification])
      [observers addObject:[[NSNotificationCenter defaultCenter] addObserverForName:name object:g_parent queue:nil
        usingBlock:^(NSNotification *note) {
          place();
          if (!g_pip && [note.name isEqual:NSWindowDidChangeScreenNotification]) syncDisplayProfile();
        }]];
    g_resizeObserver = observers;
  }
  if (install) {
    syncDisplayProfile();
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
  if (hidden) {
    clearNowPlaying();
    [g_ui closeSettings];
    [NSCursor setHiddenUntilMouseMoves:NO];
  }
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
  clearNowPlaying();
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
  g_mediaFile = nil;
  g_episode = nil;
  g_series = nil;
  g_shaderDirectory = nil;
  g_displayID = nil;
  g_flipMask = 0;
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
  for (const char *name : {"volume", "time-pos", "duration", "chapter", "video-params/w", "video-params/h", "demuxer-cache-duration", "stream-pos", "sub-delay", "audio-delay", "sub-speed"})
    M.observe_property(g_mpv, g_loadId, name, MPV_FORMAT_DOUBLE);
  for (const char *name : {"mute", "pause", "eof-reached", "paused-for-cache", "sub-visibility"})
    M.observe_property(g_mpv, g_loadId, name, MPV_FORMAT_FLAG);
  M.observe_property(g_mpv, g_loadId, "video-params/gamma", MPV_FORMAT_STRING);
  M.observe_property(g_mpv, g_loadId, "sub-text", MPV_FORMAT_STRING);
  M.observe_property(g_mpv, g_loadId, "media-title", MPV_FORMAT_STRING);
  M.observe_property(g_mpv, g_loadId, "track-list", MPV_FORMAT_NODE);
  M.observe_property(g_mpv, g_loadId, "chapter-list", MPV_FORMAT_NODE);
  M.observe_property(g_mpv, g_loadId, "video-out-params/rotate", MPV_FORMAT_DOUBLE);
}

// mpv exposes tracks, audio devices and chapters as arrays of property maps.
static NSArray *propertyEntries(mpv_node *node) {
  NSMutableArray *entries = [NSMutableArray array];
  if (node->format != MPV_FORMAT_NODE_ARRAY) return entries;
  for (int i = 0; i < node->u.list->num; ++i) {
    const mpv_node &entry = node->u.list->values[i];
    if (entry.format != MPV_FORMAT_NODE_MAP) continue;
    NSMutableDictionary *fields = [NSMutableDictionary dictionary];
    for (int j = 0; j < entry.u.list->num; ++j) {
      NSString *key = [NSString stringWithUTF8String:entry.u.list->keys[j]];
      const mpv_node &value = entry.u.list->values[j];
      if (value.format == MPV_FORMAT_STRING) fields[key] = [NSString stringWithUTF8String:value.u.string];
      else if (value.format == MPV_FORMAT_INT64) fields[key] = @(value.u.int64);
      else if (value.format == MPV_FORMAT_DOUBLE) fields[key] = @(value.u.double_);
      else if (value.format == MPV_FORMAT_FLAG) fields[key] = @(value.u.flag);
    }
    [entries addObject:fields];
  }
  return entries;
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
    } else if (ev->event_id == MPV_EVENT_PLAYBACK_RESTART && g_ready) {
      updateNowPlaying();
      emit(env, "playback-restart", NULL);
    } else if (ev->event_id == MPV_EVENT_VIDEO_RECONFIG) {
      attachSoon(g_mpv, 50);
    } else if (ev->event_id == MPV_EVENT_PROPERTY_CHANGE) {
      mpv_event_property *p = (mpv_event_property *)ev->data;
      if (!p->data || p->format == MPV_FORMAT_NONE) continue;
      if (ev->reply_userdata && (!g_ready || ev->reply_userdata != g_loadId)) continue;
      NSString *key = [NSString stringWithUTF8String:p->name];
      if (p->format == MPV_FORMAT_NODE) {
        g_props[key] = propertyEntries((mpv_node *)p->data);
        if ([key isEqual:@"chapter-list"]) {
          [g_ui chaptersChanged];
          NSData *data = [NSJSONSerialization dataWithJSONObject:g_props[key] options:0 error:nil];
          if (data && napi_create_string_utf8(env, (const char *)data.bytes, data.length, &v) == napi_ok)
            emit(env, "chapters", v);
        }
        if ([key isEqual:@"track-list"]) {
          NSMutableArray *selected = [NSMutableArray array];
          for (NSDictionary *track in g_props[key]) {
            if (![track[@"selected"] boolValue] || [track[@"type"] isEqual:@"video"]) continue;
            [selected addObject:track];
          }
          NSData *data = [NSJSONSerialization dataWithJSONObject:selected options:0 error:nil];
          if (data && napi_create_string_utf8(env, (const char *)data.bytes, data.length, &v) == napi_ok)
            emit(env, "track-list", v);
        }
        [g_ui.settings refreshProperty:key];
        continue;
      }
      if (p->format == MPV_FORMAT_DOUBLE) {
        g_props[key] = @(*(double *)p->data);
        if ([key isEqual:@"time-pos"]) updateNowPlaying(true);
        else if ([key isEqual:@"duration"] || [key isEqual:@"speed"]) updateNowPlaying();
        if ([key isEqual:@"video-out-params/rotate"]) applyFlips();
        [g_ui property:p->name number:*(double *)p->data];
        [g_ui.settings refreshProperty:key];
        napi_create_double(env, *(double *)p->data, &v);
      } else if (p->format == MPV_FORMAT_FLAG) {
        bool on = *(int *)p->data;
        if (on && !strcmp(p->name, "vo-configured")) attachSoon(g_mpv, 50);
        g_props[key] = @(on);
        if ([key isEqual:@"eof-reached"] && on) clearNowPlaying();
        else if ([key isEqual:@"pause"] || [key isEqual:@"paused-for-cache"]) updateNowPlaying();
        [g_ui property:p->name number:on];
        napi_get_boolean(env, on, &v);
      } else {
        if (p->format == MPV_FORMAT_STRING) {
          g_props[key] = [NSString stringWithUTF8String:*(char **)p->data ?: ""] ?: @"";
          if ([key isEqual:@"sub-text"] && napi_create_string_utf8(env, [g_props[key] UTF8String], NAPI_AUTO_LENGTH, &v) == napi_ok)
            emit(env, "caption", v);
          if ([key isEqual:@"media-title"]) updateNowPlaying();
          [g_ui property:p->name text:*(char **)p->data];
          [g_ui.settings refreshProperty:key];
        }
        continue;
      }
      emit(env, p->name, v);
    } else if (ev->event_id == MPV_EVENT_CLIENT_MESSAGE) {
      mpv_event_client_message *m = (mpv_event_client_message *)ev->data;
      if (m->num_args < 2 || strcmp(m->args[0], "kinoir")) continue;
      if (m->num_args == 3 && !strcmp(m->args[1], "next") &&
          (!g_mediaTargets || strtoull(m->args[2], NULL, 10) != g_loadId)) continue;
      if (!strcmp(m->args[1], "chapter-step")) {
        if (m->num_args == 4 && g_ready && strtoull(m->args[2], NULL, 10) == g_loadId) {
          NSInteger chapter = [g_props[@"chapter"] ?: @(-1) integerValue] + atoi(m->args[3]);
          if (chapter >= 0 && chapter < (NSInteger)[g_props[@"chapter-list"] count])
            cmd(@[@"set", @"chapter", @(chapter).stringValue]);
        }
        continue;
      }
      napi_create_string_utf8(env, m->args[1], NAPI_AUTO_LENGTH, &v);
      emit(env, "message", v);
    } else if (ev->event_id == MPV_EVENT_COMMAND_REPLY) {
      if (ev->reply_userdata == g_loadId && ev->error < 0) {
        clearNowPlaying();
        emit(env, "error", NULL);
      }
    } else if (ev->event_id == MPV_EVENT_END_FILE) {
      mpv_event_end_file *end = (mpv_event_end_file *)ev->data;
      if (end->playlist_entry_id == g_entryId && end->reason == MPV_END_FILE_REASON_ERROR) {
        clearNowPlaying();
        emit(env, "error", NULL);
      }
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

// Reuse a loaded engine and its window when opening another file.
static napi_value Start(napi_env env, napi_callback_info info) {
  size_t argc = 5; napi_value a[5];
  napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  if (argc < 3) return fail(env, "start(libPaths, handle, onEvent, [options], [shaderDirectory])");
  if (g_stopDeferred) return fail(env, "player is still stopping");
  [NSWindow setAllowsAutomaticWindowTabbing:NO];
  if (!loadLib(strings(env, a[0]))) return fail(env, "libmpv not found");
  if (g_callback) { napi_delete_reference(env, g_callback); g_callback = NULL; }
  napi_create_reference(env, a[2], 1, &g_callback);
  if (g_mpv) { setHidden(true); attach(); return NULL; }

  void *buf = NULL; size_t len = 0;
  if (napi_get_buffer_info(env, a[1], &buf, &len) != napi_ok || len < sizeof(void *))
    return fail(env, "bad window handle");
  NSView *view = (__bridge NSView *)(*(void **)buf);
  g_shaderDirectory = argc > 4 ? [NSString stringWithUTF8String:str(env, a[4]).c_str()] : nil;
  g_parent = view.window;
  if (!g_parent) return fail(env, "window is not on screen");
  disallowTabs(g_parent);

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
  g_props = [NSMutableDictionary dictionary];
  syncDisplayProfile();
  NSDictionary *profile = g_props[@"display-profile"];
  NSString * __attribute__((objc_precise_lifetime)) rotation = [profile[@"video-rotate"] stringValue] ?: @"0";
  // AppKit places both windows. A forced mpv geometry can snap PiP back on a scale or rotation change.
  const char *opts[][2] = {
    {"video-rotate", rotation.UTF8String}, {"panscan", [profile[@"panscan"] boolValue] ? "1" : "0"},
    {"title", g_title.UTF8String},
    {"border", "no"}, {"keepaspect-window", "no"}, {"auto-window-resize", "no"}, {"window-dragging", "no"},
    {"idle", "yes"}, {"keep-open", "yes"}, {"force-window", "no"},
    {"osc", "no"}, {"input-default-bindings", "yes"}, {"input-vo-keyboard", "yes"},
    {"input-media-keys", "no"},  // Kinoir routes media keys through the current library episode.
    {"osd-align-x", "center"}, {"osd-margin-y", "90"}, {"osd-font-size", "22"},
    {"sub-auto", "fuzzy"}, {"hwdec", "auto-safe"}
  };
  for (auto &o : opts) M.set_option_string(h, o[0], o[1]);
  if (argc > 3) {                                        // extra "name=value" options from JS
    for (const auto &kv : strings(env, a[3])) {
      size_t eq = kv.find('=');
      if (eq != std::string::npos) M.set_option_string(h, kv.substr(0, eq).c_str(), kv.substr(eq + 1).c_str());
    }
  }
  if (const char *log = getenv("KINOIR_MPV_LOG")) M.set_option_string(h, "log-file", log);   // debugging aid
  if (M.initialize(h) < 0) { g_mpv = h; stop(env); return fail(env, "mpv_initialize failed"); }
  g_mpv = h;
  g_hidden = true;
  g_loadId = 0;
  g_ready = false;
  M.observe_property(h, 0, "vo-configured", MPV_FORMAT_FLAG);
  M.observe_property(h, 0, "audio-device-list", MPV_FORMAT_NODE);
  M.observe_property(h, 0, "audio-device", MPV_FORMAT_STRING);
  for (const char *name : {"video-rotate", "panscan", "speed", "sub-scale"})
    M.observe_property(h, 0, name, MPV_FORMAT_DOUBLE);
  M.set_wakeup_callback(h, wakeup, NULL);
  return NULL;
}

static napi_value Command(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value a[2];
  napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  if (!g_mpv || argc < 1) return NULL;
  std::vector<std::string> args = strings(env, a[0]);
  if (args.size() == 2 && args[0] == "kinoir-skip") {
    NSString *label = [NSString stringWithUTF8String:args[1].c_str()];
    g_ui.segment.title = [label stringByAppendingString:@"   I"];
    g_ui.segment.accessibilityLabel = label;
    g_ui.segment.hidden = !label.length;
    return NULL;
  }
  if (args.size() == 2 && args[0] == "kinoir-strip") {
    NSData *data = [NSData dataWithBytes:args[1].data() length:args[1].size()];
    NSDictionary *strip = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    NSMutableArray *colors = [NSMutableArray array];
    for (NSString *hex in strip[@"colors"]) {
      unsigned rgb = (unsigned)strtoul(hex.UTF8String+1, NULL, 16);
      [colors addObject:[NSColor colorWithSRGBRed:(rgb >> 16)/255.0 green:((rgb >> 8)&255)/255.0 blue:(rgb&255)/255.0 alpha:1]];
    }
    g_ui.scanlines.hidden = ![strip[@"crt"] boolValue];
    g_ui.seek.colors = colors;
    g_ui.seek.breaks = strip[@"breaks"];
    [g_ui.seek setNeedsDisplay:YES];
    return NULL;
  }
  if (args.size() == 2 && args[0] == "kinoir-sync-state") {
    g_props[@"sync-state"] = [NSString stringWithUTF8String:args[1].c_str()];
    [g_ui.settings refreshProperty:@"sync-state"];
    return NULL;
  }
  bool loading = !args.empty() && args[0] == "loadfile";
  if (loading) {
    if (!g_ready && g_loadId) return fail(env, "previous file is still loading");
    double loadId = 0;
    if (argc < 2 || napi_get_value_double(env, a[1], &loadId) != napi_ok || loadId <= 0)
      return fail(env, "loadfile requires a load ID");
    clearNowPlaying();
    if (g_loadId) M.unobserve_property(g_mpv, g_loadId);
    g_loadId = (uint64_t)loadId;
    g_entryId = -1;
    g_ready = false;
    [g_props removeObjectsForKeys:@[@"sync-state", @"time-pos", @"duration", @"pause", @"paused-for-cache", @"eof-reached", @"media-title", @"track-list", @"chapter-list", @"chapter", @"video-out-params/rotate", @"video-params/w", @"video-params/h", @"video-params/gamma", @"demuxer-cache-duration"]];
    g_mediaFile = args.size() > 1 ? [NSString stringWithUTF8String:args[1].c_str()] : nil;
    g_ui.scanlines.hidden = YES;
    g_ui.seek.colors = nil; g_ui.seek.breaks = nil;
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
static napi_value Reveal(napi_env env, napi_callback_info) {
  bool attached = g_ready && g_child && g_ui.window == g_child && (g_pip || g_child.parentWindow == g_parent);
  if (attached) {
    setHidden(false);
    startNowPlaying();
  }
  napi_value result;
  napi_get_boolean(env, attached, &result);
  return result;
}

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
    @"frame=%@ parentFrame=%@ attached=%d onActiveSpace=%d parentOnActiveSpace=%d appActive=%d visible=%d level=%ld pip=%d parentFullscreen=%d key=%d childTabs=%lu parentTabs=%lu barHidden=%d topHidden=%d loadId=%llu ready=%d frameMatchesParent=%d parentStyle=%lu childStyle=%lu",
    NSStringFromRect(g_child.frame), NSStringFromRect(g_parent.frame), g_child.parentWindow == g_parent,
    g_child.isOnActiveSpace, g_parent.isOnActiveSpace, NSApp.isActive, g_child.isVisible, (long)g_child.level, g_pip,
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

// Only display labels and coordinates cross the native episode-menu boundary.
static napi_value SetNext(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value a[3];
  napi_get_cb_info(env, info, &argc, a, NULL, NULL);
  if (argc) napi_get_value_bool(env, a[0], &g_hasNext);
  g_episode = argc > 1 ? [NSString stringWithUTF8String:str(env, a[1]).c_str()] : nil;
  g_series = nil;
  if (argc > 2) {
    std::string json = str(env, a[2]);
    if (!json.empty()) {
      NSData *data = [NSData dataWithBytes:json.data() length:json.size()];
      NSDictionary *series = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
      if ([series isKindOfClass:NSDictionary.class] && [series[@"seasons"] isKindOfClass:NSArray.class] &&
          [series[@"s"] isKindOfClass:NSNumber.class] && [series[@"e"] isKindOfClass:NSNumber.class]) {
        BOOL valid = YES;
        for (NSDictionary *season in series[@"seasons"])
          if (![season isKindOfClass:NSDictionary.class] || ![season[@"name"] isKindOfClass:NSString.class] ||
              ![season[@"episodes"] isKindOfClass:NSArray.class]) { valid = NO; break; }
        if (valid) g_series = series;
      }
    }
  }
  if (g_ui) { g_ui.hasNext = g_hasNext; g_ui.navigationDirty = YES; [g_ui layout]; }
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
    {"reveal", NULL, Reveal, NULL, NULL, NULL, napi_default, NULL},
    {"pip", NULL, Pip, NULL, NULL, NULL, napi_default, NULL},
    {"setRight", NULL, SetRight, NULL, NULL, NULL, napi_default, NULL},
    {"setNext", NULL, SetNext, NULL, NULL, NULL, napi_default, NULL},
    {"snapshot", NULL, Snapshot, NULL, NULL, NULL, napi_default, NULL},
    {"info", NULL, Info, NULL, NULL, NULL, napi_default, NULL}
  };
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
  return exports;
}
