#import <AppKit/AppKit.h>

NSString *KinoirChapterTitle(NSDictionary *chapter, NSUInteger index);

@interface KinoirTimeline : NSSlider
@property double bufferSeconds;
@property(copy) NSArray<NSColor *> *colors;
@property(copy) NSArray<NSNumber *> *breaks;
@property(copy) NSArray<NSDictionary *> *chapters;
@property(copy) void (^hover)(NSEvent *);
- (double)timeAtX:(CGFloat)x;
@end

// Keep the first item, which supplies the pull-down button's icon.
void KinoirFillNavigation(NSMenu *menu, NSDictionary *series, NSArray *chapters, NSInteger currentChapter,
                          uint64_t loadID, id target, SEL action);
