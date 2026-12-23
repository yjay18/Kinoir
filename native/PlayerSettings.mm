#import "PlayerSettings.h"
#import <QuartzCore/QuartzCore.h>

NSColor *KinoirPlayerAccent(void) {
  return [NSColor colorWithSRGBRed:0.96 green:0.81 blue:0.47 alpha:1];
}

@implementation KinoirPlayerPanel
- (instancetype)initWithFrame:(NSRect)frame {
  if ((self = [super initWithFrame:frame])) {
    self.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    self.wantsLayer = YES;
    self.layer.backgroundColor = [NSColor colorWithSRGBRed:0.055 green:0.063 blue:0.068 alpha:0.96].CGColor;
    self.layer.borderColor = [NSColor colorWithWhite:1 alpha:0.20].CGColor;
    self.layer.borderWidth = 1;
    self.layer.cornerRadius = 9;
    self.layer.cornerCurve = kCACornerCurveContinuous;
    self.layer.masksToBounds = YES;
  }
  return self;
}
@end

@interface FlippedSettingsContent : NSView
@end
@implementation FlippedSettingsContent
- (BOOL)isFlipped { return YES; }
@end

@implementation KinoirPlayerSettings {
  NSDictionary *_properties;
  void (^_setPicture)(NSString *, NSNumber *);
  void (^_command)(NSArray<NSString *> *);
  void (^_dismiss)(void);
  NSTextField *_heading, *_delayValue, *_display;
  NSButton *_close, *_sync, *_undo;
  NSSegmentedControl *_tabs, *_rotation, *_fit;
  NSButton *_horizontal, *_vertical;
  NSPopUpButton *_speed, *_track, *_scale, *_output;
  NSStepper *_delay;
  NSScrollView *_scroll;
  FlippedSettingsContent *_body;
  NSMutableArray<NSArray<NSView *> *> *_rows;
}

- (BOOL)isFlipped { return YES; }
- (NSView *)initialKeyView { return _tabs; }

- (NSSegmentedControl *)segments:(NSArray<NSString *> *)labels action:(SEL)action label:(NSString *)label {
  NSSegmentedControl *s = [NSSegmentedControl segmentedControlWithLabels:labels
    trackingMode:NSSegmentSwitchTrackingSelectOne target:self action:action];
  s.segmentStyle = NSSegmentStyleRounded;
  s.selectedSegmentBezelColor = [NSColor colorWithSRGBRed:0.59 green:0.43 blue:0.17 alpha:1];
  s.segmentDistribution = NSSegmentDistributionFillEqually;
  s.accessibilityLabel = label;
  return s;
}

- (instancetype)initWithProperties:(NSDictionary *)properties setPicture:(void (^)(NSString *, NSNumber *))setPicture
                           command:(void (^)(NSArray<NSString *> *))command
                           dismiss:(void (^)(void))dismiss {
  if ((self = [super initWithFrame:NSZeroRect])) {
    _properties = properties;
    _setPicture = [setPicture copy];
    _command = [command copy];
    _dismiss = [dismiss copy];
    _heading = [NSTextField labelWithString:@"Player settings"];
    _heading.font = [NSFont systemFontOfSize:19 weight:NSFontWeightSemibold];
    [self addSubview:_heading];
    _close = [NSButton buttonWithImage:[NSImage imageWithSystemSymbolName:@"xmark" accessibilityDescription:@"Close settings"]
      target:self action:@selector(closeSettings:)];
    _close.bordered = NO;
    _close.accessibilityLabel = _close.toolTip = @"Close settings";
    [self addSubview:_close];
    _tabs = [self segments:@[@"Video", @"Audio", @"Subtitles"] action:@selector(changeSection:) label:@"Settings section"];
    _tabs.controlSize = NSControlSizeLarge;
    _tabs.selectedSegment = 0;
    [self addSubview:_tabs];
    _scroll = [NSScrollView new];
    _scroll.drawsBackground = NO;
    _scroll.hasVerticalScroller = YES;
    _scroll.autohidesScrollers = YES;
    _scroll.scrollerStyle = NSScrollerStyleOverlay;
    _body = [FlippedSettingsContent new];
    _scroll.documentView = _body;
    [self addSubview:_scroll];
    _rows = [NSMutableArray array];
    [self changeSection:_tabs];
  }
  return self;
}

- (void)addRow:(NSString *)title value:(NSView *)value {
  NSTextField *label = [NSTextField labelWithString:title];
  label.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
  label.textColor = [NSColor colorWithWhite:0.89 alpha:1];
  [_body addSubview:label];
  [_body addSubview:value];
  [_rows addObject:@[label, value]];
}

- (NSPopUpButton *)choices:(NSArray<NSNumber *> *)options suffix:(NSString *)suffix label:(NSString *)label {
  NSPopUpButton *popup = [[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:NO];
  popup.accessibilityLabel = label;
  popup.target = self;
  popup.action = @selector(pickValue:);
  for (NSNumber *v in options) {
    double displayed = [suffix isEqual:@"%"] ? 100 * v.doubleValue : v.doubleValue;
    [popup addItemWithTitle:[NSString stringWithFormat:@"%g%@", displayed, suffix]];
    popup.lastItem.representedObject = v;
  }
  return popup;
}

- (void)changeSection:(id)sender {
  for (NSView *v in _body.subviews.copy) [v removeFromSuperview];
  [_rows removeAllObjects];
  if (_tabs.selectedSegment == 0) {
    _rotation = [self segments:@[@"0°", @"90°", @"180°", @"270°"] action:@selector(rotate:) label:@"Clockwise rotation"];
    [self addRow:@"Rotation" value:_rotation];
    _fit = [self segments:@[@"Fit", @"Fill"] action:@selector(changeFit:) label:@"Picture size"];
    [self addRow:@"Picture size" value:_fit];
    _horizontal = [NSButton checkboxWithTitle:@"Horizontal" target:self action:@selector(flip:)];
    _vertical = [NSButton checkboxWithTitle:@"Vertical" target:self action:@selector(flip:)];
    NSStackView *flips = [NSStackView stackViewWithViews:@[_horizontal, _vertical]];
    flips.spacing = 12;
    [self addRow:@"Flip" value:flips];
    _display = [NSTextField labelWithString:@""];
    _display.lineBreakMode = NSLineBreakByTruncatingTail;
    [self addRow:@"Saved for" value:_display];
    _speed = [self choices:@[@0.5, @0.75, @1, @1.25, @1.5, @2] suffix:@"×" label:@"Playback speed"];
    [self addRow:@"Speed" value:_speed];
    for (NSString *key in @[@"video-rotate", @"panscan", @"display-profile", @"speed"]) [self refreshProperty:key];
  } else {
    _track = [[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:NO];
    BOOL audio = _tabs.selectedSegment == 1;
    _track.accessibilityLabel = audio ? @"Audio track" : @"Subtitle track";
    _track.target = self;
    _track.action = @selector(pickTrack:);
    [self addRow:_track.accessibilityLabel value:_track];
    [self refreshProperty:@"track-list"];
    if (audio) {
      _output = [[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:NO];
      _output.accessibilityLabel = @"Audio output";
      _output.target = self;
      _output.action = @selector(pickOutput:);
      [self addRow:@"Output" value:_output];
      [self refreshOutputs];
    } else {
      _scale = [self choices:@[@0.75, @1, @1.25, @1.5, @2, @3] suffix:@"%" label:@"Subtitle size"];
      [self addRow:@"Text size" value:_scale];
      [self refreshProperty:@"sub-scale"];
    }
    _delayValue = [NSTextField labelWithString:@""];
    _delayValue.font = [NSFont monospacedDigitSystemFontOfSize:13 weight:NSFontWeightMedium];
    _delay = [NSStepper new];
    _delay.minValue = -3600;
    _delay.maxValue = 3600;
    _delay.increment = audio ? 0.05 : 0.25;
    _delay.valueWraps = NO;
    _delay.accessibilityLabel = audio ? @"Audio delay in seconds" : @"Subtitle delay in seconds";
    _delay.target = self;
    _delay.action = @selector(changeDelay:);
    NSButton *reset = [NSButton buttonWithTitle:@"Reset" target:self action:@selector(resetDelay:)];
    reset.accessibilityLabel = audio ? @"Reset audio delay" : @"Reset subtitle delay";
    NSStackView *timing = [NSStackView stackViewWithViews:@[_delayValue, _delay, reset]];
    timing.spacing = 8;
    [self addRow:audio ? @"Audio delay" : @"Delay" value:timing];
    [self refreshProperty:audio ? @"audio-delay" : @"sub-delay"];
    if (!audio) {
      _sync = [NSButton buttonWithTitle:@"Auto-sync" target:self action:@selector(syncSubtitles:)];
      _sync.accessibilityLabel = @"Auto-sync subtitles";
      _sync.toolTip = @"Match the selected text track to speech on this Mac";
      _undo = [NSButton buttonWithTitle:@"Undo" target:self action:@selector(undoSync:)];
      _undo.accessibilityLabel = @"Undo subtitle sync";
      NSStackView *buttons = [NSStackView stackViewWithViews:@[_sync, _undo]];
      buttons.spacing = 8;
      [self addRow:@"Speech" value:buttons];
      [self refreshProperty:@"sync-state"];
      NSButton *search = [NSButton buttonWithTitle:@"Find subtitles online…" target:self action:@selector(findSubtitles:)];
      [self addRow:@"" value:search];
    }
  }
  self.needsLayout = YES;
  [self layoutSubtreeIfNeeded];
  [_body scrollPoint:NSZeroPoint];
}

- (void)layout {
  [super layout];
  CGFloat w = NSWidth(self.bounds), h = NSHeight(self.bounds), pad = 16;
  _heading.frame = NSMakeRect(pad, 15, MAX(0, w - 80), 26);
  _close.frame = NSMakeRect(w - 46, 7, 40, 40);
  _tabs.frame = NSMakeRect(pad - 2, 50, MAX(1, w - 2 * pad + 4), 32);
  _scroll.frame = NSMakeRect(pad, 88, MAX(1, w - 2 * pad), MAX(1, h - 98));
  CGFloat width = _scroll.contentSize.width;
  BOOL stacked = width < 285;
  CGFloat y = 0;
  for (NSArray<NSView *> *row in _rows) {
    NSTextField *label = (NSTextField *)row[0];
    BOOL above = stacked && label.stringValue.length;
    label.frame = NSMakeRect(0, y + (above ? 2 : 11), above ? width : 94, 19);
    CGFloat x = stacked ? 0 : 100;
    row[1].frame = NSMakeRect(x, y + (above ? 24 : 5), MAX(1, width - x), 30);
    y += above ? 62 : 42;
  }
  _body.frame = NSMakeRect(0, 0, width, MAX(y, _scroll.contentSize.height));
}

- (void)closeSettings:(id)sender { _dismiss(); }
- (void)syncSubtitles:(id)sender { _command(@[@"script-message", @"kinoir", @"sub-sync"]); }
- (void)undoSync:(id)sender { _command(@[@"script-message", @"kinoir", @"sub-undo"]); }
- (void)findSubtitles:(id)sender {
  _command(@[@"script-message", @"kinoir", @"subs"]);
  _dismiss();
}
- (void)rotate:(NSSegmentedControl *)s {
  _setPicture(@"video-rotate", @(90 * s.selectedSegment));
}
- (void)changeFit:(NSSegmentedControl *)s { _setPicture(@"panscan", @(s.selectedSegment == 1)); }
- (void)pickValue:(NSPopUpButton *)p {
  _command(@[@"set", p == _speed ? @"speed" : @"sub-scale", [p.selectedItem.representedObject stringValue]]);
}
- (void)changeDelay:(NSStepper *)s {
  _command(@[@"set", _tabs.selectedSegment == 1 ? @"audio-delay" : @"sub-delay",
             [NSString stringWithFormat:@"%.2f", s.doubleValue]]);
}
- (void)resetDelay:(id)sender {
  if (_tabs.selectedSegment == 2) _command(@[@"script-message", @"kinoir", @"sub-reset"]);
  else { _delay.doubleValue = 0; [self changeDelay:_delay]; }
}
- (void)pickOutput:(NSPopUpButton *)p { _command(@[@"set", @"audio-device", p.selectedItem.representedObject]); }
- (void)pickTrack:(NSPopUpButton *)p {
  _command(@[@"set", _tabs.selectedSegment == 1 ? @"aid" : @"sid", p.selectedItem.representedObject]);
}

- (void)flip:(NSButton *)button {
  _setPicture(button == _horizontal ? @"horizontal" : @"vertical", @(button.state == NSControlStateValueOn));
}

- (void)refreshTracks {
  BOOL audio = _tabs.selectedSegment == 1;
  [_track removeAllItems];
  if (!audio) {
    [_track addItemWithTitle:@"Off"];
    _track.lastItem.representedObject = @"no";
  }
  NSMenuItem *selected = nil;
  for (NSDictionary *t in _properties[@"track-list"]) {
    if (![t[@"type"] isEqual:audio ? @"audio" : @"sub"]) continue;
    NSString *name = t[@"title"], *lang = t[@"lang"];
    NSString *text = name.length && lang.length ? [NSString stringWithFormat:@"%@ (%@)", name, lang]
      : name.length ? name : lang.length ? lang.uppercaseString : [NSString stringWithFormat:@"Track %@", t[@"id"]];
    if ([t[@"external"] boolValue]) text = [text stringByAppendingString:@", from a file"];
    NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:text action:nil keyEquivalent:@""];
    item.representedObject = [t[@"id"] stringValue];
    [_track.menu addItem:item];
    if ([t[@"selected"] boolValue]) selected = item;
  }
  _track.enabled = _track.numberOfItems > (audio ? 0 : 1);
  if (!_track.numberOfItems) [_track addItemWithTitle:@"No audio tracks"];
  [_track selectItem:selected ?: _track.itemArray.firstObject];
}

- (void)refreshOutputs {
  [_output removeAllItems];
  [_output addItemWithTitle:@"System default"];
  _output.lastItem.representedObject = @"auto";
  for (NSDictionary *device in _properties[@"audio-device-list"]) {
    NSString *name = device[@"name"];
    if (!name.length || [name isEqual:@"auto"]) continue;
    NSString *label = device[@"description"];
    NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:label.length ? label : name action:nil keyEquivalent:@""];
    item.representedObject = name;
    [_output.menu addItem:item];
  }
  NSString *current = _properties[@"audio-device"] ?: @"auto";
  NSInteger index = [_output indexOfItemWithRepresentedObject:current];
  if (index < 0) {
    [_output addItemWithTitle:[NSString stringWithFormat:@"%@ (unavailable)", current]];
    _output.lastItem.representedObject = current;
    index = _output.numberOfItems - 1;
  }
  [_output selectItemAtIndex:index];
  _output.toolTip = _output.titleOfSelectedItem;
}

- (void)refreshProperty:(NSString *)name {
  id v = _properties[name];
  NSInteger tab = _tabs.selectedSegment;
  if (tab == 2 && [name isEqual:@"sync-state"]) {
    BOOL busy = [v isEqual:@"busy"];
    _sync.title = busy ? @"Matching…" : @"Auto-sync";
    _sync.enabled = !busy;
    _undo.title = busy ? @"Cancel" : @"Undo";
    _undo.enabled = busy || [v isEqual:@"applied"];
  } else if (tab == 0 && [name isEqual:@"video-rotate"]) {
    NSInteger degrees = [v integerValue];
    _rotation.selectedSegment = degrees >= 0 && degrees < 360 && degrees % 90 == 0 ? degrees / 90 : -1;
    NSImage *check = [[NSImage imageWithSystemSymbolName:@"checkmark" accessibilityDescription:nil]
      imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:10 weight:NSFontWeightBold]];
    for (NSInteger i = 0; i < _rotation.segmentCount; i++)
      [_rotation setImage:i == _rotation.selectedSegment ? check : nil forSegment:i];
  } else if (tab == 0 && [name isEqual:@"panscan"]) _fit.selectedSegment = [v doubleValue] >= 1 ? 1 : 0;
  else if (tab == 0 && [name isEqual:@"display-profile"]) {
    _display.stringValue = _properties[@"display-name"] ?: @"Current display";
    _display.toolTip = _display.stringValue;
    _horizontal.state = [v[@"horizontal"] boolValue] ? NSControlStateValueOn : NSControlStateValueOff;
    _vertical.state = [v[@"vertical"] boolValue] ? NSControlStateValueOn : NSControlStateValueOff;
  } else if ((tab == 0 && [name isEqual:@"speed"]) || (tab == 2 && [name isEqual:@"sub-scale"])) {
    NSPopUpButton *p = tab == 0 ? _speed : _scale;
    NSNumber *value = v ?: @1;
    NSInteger i = [p indexOfItemWithRepresentedObject:value];
    if (i < 0) {
      NSString *text = tab == 0 ? [NSString stringWithFormat:@"%g×", value.doubleValue]
                                : [NSString stringWithFormat:@"%.0f%%", value.doubleValue * 100];
      [p addItemWithTitle:text];
      p.lastItem.representedObject = value;
      i = p.numberOfItems - 1;
    }
    [p selectItemAtIndex:i];
  } else if ((tab == 1 && [name isEqual:@"audio-delay"]) || (tab == 2 && [name isEqual:@"sub-delay"])) {
    _delay.doubleValue = [v doubleValue];
    _delayValue.stringValue = tab == 1 ? [NSString stringWithFormat:@"%+.0f ms", 1000 * [v doubleValue]]
                                       : [NSString stringWithFormat:@"%+.2f s", [v doubleValue]];
  } else if (tab == 1 && ([name isEqual:@"audio-device-list"] || [name isEqual:@"audio-device"])) {
    [self refreshOutputs];
  } else if (tab != 0 && [name isEqual:@"track-list"]) [self refreshTracks];
}
@end
