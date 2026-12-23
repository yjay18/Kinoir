#import "PlayerNavigation.h"

NSString *KinoirChapterTitle(NSDictionary *chapter, NSUInteger index) {
  NSString *title = chapter[@"title"];
  return title.length ? title : [NSString stringWithFormat:@"Chapter %lu", (unsigned long)index + 1];
}

@implementation KinoirTimeline {
  NSTrackingArea *_tracking;
}
- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if (_tracking) [self removeTrackingArea:_tracking];
  _tracking = [[NSTrackingArea alloc] initWithRect:NSZeroRect options:NSTrackingInVisibleRect |
    NSTrackingActiveAlways | NSTrackingMouseEnteredAndExited | NSTrackingMouseMoved owner:self userInfo:nil];
  [self addTrackingArea:_tracking];
}
- (void)mouseEntered:(NSEvent *)event { if (self.hover) self.hover(event); }
- (void)mouseMoved:(NSEvent *)event { if (self.hover) self.hover(event); }
- (void)mouseExited:(NSEvent *)event { if (self.hover) self.hover(nil); }

- (NSRect)travel {
  NSSliderCell *cell = (NSSliderCell *)self.cell;
  NSRect bar = [cell barRectFlipped:self.isFlipped];
  CGFloat inset = NSWidth([cell knobRectFlipped:self.isFlipped]) / 2;
  return NSMakeRect(NSMinX(bar) + inset, NSMinY(bar), MAX(1, NSWidth(bar) - 2 * inset), NSHeight(bar));
}

- (double)timeAtX:(CGFloat)x {
  NSRect travel = self.travel;
  return self.maxValue * MAX(0, MIN(1, (x - NSMinX(travel)) / NSWidth(travel)));
}

- (void)drawRect:(NSRect)dirty {
  NSRect travel = self.travel;
  CGFloat y = round(NSMidY(self.bounds)), width = NSWidth(travel);
  double duration = MAX(1, self.maxValue);
  CGFloat head = round(width * self.doubleValue / duration), base = NSMinX(travel);
  CGFloat buffered = MIN(width, head + width * MAX(0, self.bufferSeconds) / duration);
  if (self.colors.count) {
    CGFloat stripe = width / self.colors.count;
    for (NSUInteger i = 0; i < self.colors.count; ++i) {
      [[self.colors[i] colorWithAlphaComponent:i * stripe > head ? 0.56 : 1] setFill];
      NSRectFillUsingOperation(NSMakeRect(base+i*stripe,y-10,ceil(stripe),20), NSCompositingOperationSourceOver);
    }
    [[NSColor colorWithWhite:1 alpha:0.45] setFill];
    NSRectFillUsingOperation(NSMakeRect(base+head, y-10, buffered-head, 1), NSCompositingOperationSourceOver);
  } else {
    [[NSColor colorWithWhite:1 alpha:0.23] setFill];
    NSRectFill(NSMakeRect(base, y - 2, width, 4));
    [[NSColor colorWithWhite:1 alpha:0.42] setFill];
    NSRectFill(NSMakeRect(base + head, y - 2, buffered - head, 4));
    [self.trackFillColor setFill];
    NSRectFill(NSMakeRect(base, y - 2, head, 4));
  }
  [[NSColor colorWithWhite:0.03 alpha:0.96] setFill];
  for (NSDictionary *chapter in self.chapters) {
    double t = [chapter[@"time"] doubleValue];
    if (t <= 0 || t >= duration) continue;
    NSRectFill(NSMakeRect(base + round(width * t / duration) - 1, y - 2, 3, 4));
  }
  [self.trackFillColor setFill];
  for (NSNumber *point in self.breaks)
    NSRectFill(NSMakeRect(base + round(width * point.doubleValue / duration) - 1, y - 12, 3, 24));
  if (self.colors.count) [NSColor.whiteColor setFill];
  NSRectFill(NSMakeRect(base + head - 1, y - 12, 2, 24));
}
@end

static NSMenuItem *choice(NSMenu *menu, NSString *title, NSArray *payload, id target, SEL action) {
  NSMenuItem *item = [menu addItemWithTitle:title action:action keyEquivalent:@""];
  item.target = target;
  item.representedObject = payload;
  return item;
}

void KinoirFillNavigation(NSMenu *menu, NSDictionary *series, NSArray *chapters, NSInteger currentChapter,
                          uint64_t loadID, id target, SEL action) {
  while (menu.numberOfItems > 1) [menu removeItemAtIndex:menu.numberOfItems - 1];
  menu.autoenablesItems = NO;
  NSArray *seasons = series[@"seasons"];
  NSInteger s = [series[@"s"] integerValue], e = [series[@"e"] integerValue];
  if (seasons.count) {
    NSMenuItem *previous = choice(menu, @"Previous episode", nil, target, action);
    for (NSUInteger si = 0; si < seasons.count; ++si) {
      NSDictionary *season = seasons[si];
      NSMenu *episodes = [[NSMenu alloc] initWithTitle:season[@"name"]];
      episodes.autoenablesItems = NO;
      NSArray *titles = season[@"episodes"];
      for (NSUInteger ei = 0; ei < titles.count; ++ei) {
        if (![titles[ei] isKindOfClass:NSString.class]) continue;
        NSArray *payload = @[@(loadID), @(si), @(ei)];
        NSMenuItem *item = choice(episodes, titles[ei], payload, target, action);
        if ((NSInteger)si == s && (NSInteger)ei == e) item.state = NSControlStateValueOn;
        if ((NSInteger)si < s || ((NSInteger)si == s && (NSInteger)ei < e)) previous.representedObject = payload;
      }
      if (episodes.numberOfItems) [menu addItemWithTitle:episodes.title action:nil keyEquivalent:@""].submenu = episodes;
    }
    previous.enabled = previous.representedObject != nil;
  }
  if (chapters.count) {
    NSMenu *list = [[NSMenu alloc] initWithTitle:@"Chapters"];
    if (seasons.count) [menu addItem:NSMenuItem.separatorItem];
    for (NSUInteger i = 0; i < chapters.count; ++i) {
      NSMenuItem *item = choice(list, KinoirChapterTitle(chapters[i], i), @[@(loadID), @(i)], target, action);
      if ((NSInteger)i == currentChapter) item.state = NSControlStateValueOn;
    }
    [menu addItemWithTitle:list.title action:nil keyEquivalent:@""].submenu = list;
  }
}
