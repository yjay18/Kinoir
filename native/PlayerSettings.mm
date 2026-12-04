#import "PlayerSettings.h"
#import <QuartzCore/QuartzCore.h>

static NSString *const rotationPreference = @"KinoirVideoRotation";

NSInteger KinoirSavedRotation(void) {
  NSInteger degrees = [NSUserDefaults.standardUserDefaults integerForKey:rotationPreference];
  return degrees == 90 || degrees == 180 || degrees == 270 ? degrees : 0;
}

NSColor *KinoirPlayerAccent(void) {
  return [NSColor colorWithSRGBRed:0.72 green:0.67 blue:1 alpha:1];
}

@implementation KinoirPlayerPanel
- (instancetype)initWithFrame:(NSRect)frame {
  if ((self = [super initWithFrame:frame])) {
    self.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    self.wantsLayer = YES;
    self.layer.backgroundColor = [NSColor colorWithSRGBRed:0.085 green:0.083 blue:0.11 alpha:0.96].CGColor;
    self.layer.borderColor = [NSColor colorWithWhite:1 alpha:0.20].CGColor;
    self.layer.borderWidth = 1;
    self.layer.cornerRadius = 16;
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
  NSString *_shaderDirectory;
  void (^_command)(NSArray<NSString *> *);
  void (^_dismiss)(void);
  NSTextField *_heading, *_delayValue;
  NSButton *_close;
  NSSegmentedControl *_tabs, *_rotation, *_fit;
  NSButton *_horizontal, *_vertical;
  NSPopUpButton *_speed, *_track, *_scale;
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
  s.selectedSegmentBezelColor = [NSColor colorWithSRGBRed:0.41 green:0.34 blue:0.68 alpha:1];
  s.segmentDistribution = NSSegmentDistributionFillEqually;
  s.accessibilityLabel = label;
  return s;
}

- (instancetype)initWithProperties:(NSDictionary *)properties shaderDirectory:(NSString *)directory
                           command:(void (^)(NSArray<NSString *> *))command
                           dismiss:(void (^)(void))dismiss {
  if ((self = [super initWithFrame:NSZeroRect])) {
    _properties = properties;
    _shaderDirectory = [directory copy];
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
    _speed = [self choices:@[@0.5, @0.75, @1, @1.25, @1.5, @2] suffix:@"×" label:@"Playback speed"];
    [self addRow:@"Speed" value:_speed];
    for (NSString *key in @[@"video-rotate", @"panscan", @"glsl-shaders", @"speed"]) [self refreshProperty:key];
  } else {
    _track = [[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:NO];
    BOOL audio = _tabs.selectedSegment == 1;
    _track.accessibilityLabel = audio ? @"Audio track" : @"Subtitle track";
    _track.target = self;
    _track.action = @selector(pickTrack:);
    [self addRow:_track.accessibilityLabel value:_track];
    [self refreshProperty:@"track-list"];
    if (!audio) {
      _scale = [self choices:@[@0.75, @1, @1.25, @1.5, @2, @3] suffix:@"%" label:@"Subtitle size"];
      [self addRow:@"Text size" value:_scale];
      _delayValue = [NSTextField labelWithString:@""];
      _delayValue.font = [NSFont monospacedDigitSystemFontOfSize:13 weight:NSFontWeightMedium];
      _delay = [NSStepper new];
      _delay.minValue = -3600;
      _delay.maxValue = 3600;
      _delay.increment = 0.25;
      _delay.valueWraps = NO;
      _delay.accessibilityLabel = @"Subtitle delay in seconds";
      _delay.target = self;
      _delay.action = @selector(changeDelay:);
      NSStackView *timing = [NSStackView stackViewWithViews:@[_delayValue, _delay]];
      timing.spacing = 10;
      [self addRow:@"Delay" value:timing];
      NSButton *search = [NSButton buttonWithTitle:@"Find subtitles online…" target:self action:@selector(findSubtitles:)];
      [self addRow:@"" value:search];
      [self refreshProperty:@"sub-scale"];
      [self refreshProperty:@"sub-delay"];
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
- (void)findSubtitles:(id)sender {
  _command(@[@"script-message", @"kinoir", @"subs"]);
  _dismiss();
}
- (void)rotate:(NSSegmentedControl *)s {
  NSNumber *angle = @(90 * s.selectedSegment);
  _command(@[@"set", @"video-rotate", angle.stringValue]);
  [NSUserDefaults.standardUserDefaults setInteger:angle.integerValue forKey:rotationPreference];
}
- (void)changeFit:(NSSegmentedControl *)s { _command(@[@"set", @"panscan", s.selectedSegment ? @"1" : @"0"]); }
- (void)pickValue:(NSPopUpButton *)p {
  _command(@[@"set", p == _speed ? @"speed" : @"sub-scale", [p.selectedItem.representedObject stringValue]]);
}
- (void)changeDelay:(NSStepper *)s { _command(@[@"set", @"sub-delay", @(s.doubleValue).stringValue]); }
- (void)pickTrack:(NSPopUpButton *)p {
  _command(@[@"set", _tabs.selectedSegment == 1 ? @"aid" : @"sid", p.selectedItem.representedObject]);
}

// MAIN shaders run before display rotation. Map the controls to the axes the viewer sees.
- (NSString *)flipShader:(NSButton *)button {
  BOOL sideways = ([_properties[@"video-out-params/rotate"] integerValue] % 180) == 90;
  NSString *file = (button == _horizontal) != sideways ? @"flip-x.glsl" : @"flip-y.glsl";
  return [_shaderDirectory stringByAppendingPathComponent:file];
}
- (void)flip:(NSButton *)button {
  NSString *path = [self flipShader:button];
  _command(@[@"change-list", @"glsl-shaders", button.state == NSControlStateValueOn ? @"append" : @"remove", path]);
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
    if ([t[@"external"] boolValue]) text = [text stringByAppendingString:@" — external"];
    NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:text action:nil keyEquivalent:@""];
    item.representedObject = [t[@"id"] stringValue];
    [_track.menu addItem:item];
    if ([t[@"selected"] boolValue]) selected = item;
  }
  _track.enabled = _track.numberOfItems > (audio ? 0 : 1);
  if (!_track.numberOfItems) [_track addItemWithTitle:@"No audio tracks"];
  [_track selectItem:selected ?: _track.itemArray.firstObject];
}

- (void)refreshProperty:(NSString *)name {
  id v = _properties[name];
  NSInteger tab = _tabs.selectedSegment;
  if (tab == 0 && [name isEqual:@"video-rotate"]) {
    NSInteger degrees = v ? [v integerValue] : KinoirSavedRotation();
    _rotation.selectedSegment = degrees >= 0 && degrees < 360 && degrees % 90 == 0 ? degrees / 90 : -1;
    NSImage *check = [[NSImage imageWithSystemSymbolName:@"checkmark" accessibilityDescription:nil]
      imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:10 weight:NSFontWeightBold]];
    for (NSInteger i = 0; i < _rotation.segmentCount; i++)
      [_rotation setImage:i == _rotation.selectedSegment ? check : nil forSegment:i];
  } else if (tab == 0 && [name isEqual:@"panscan"]) _fit.selectedSegment = [v doubleValue] >= 1 ? 1 : 0;
  else if (tab == 0 && ([name isEqual:@"glsl-shaders"] || [name isEqual:@"video-out-params/rotate"])) {
    for (NSButton *button in @[_horizontal, _vertical]) {
      button.enabled = _shaderDirectory.length > 0;
      button.state = [_properties[@"glsl-shaders"] containsObject:[self flipShader:button]] ? NSControlStateValueOn : NSControlStateValueOff;
    }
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
  } else if (tab == 2 && [name isEqual:@"sub-delay"]) {
    _delay.doubleValue = [v doubleValue];
    _delayValue.stringValue = [NSString stringWithFormat:@"%+.2f s", [v doubleValue]];
  } else if (tab != 0 && [name isEqual:@"track-list"]) [self refreshTracks];
}
@end
