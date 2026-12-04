#import <AppKit/AppKit.h>

NSColor *KinoirPlayerAccent(void);

@interface KinoirPlayerPanel : NSView
@end

@interface KinoirPlayerSettings : KinoirPlayerPanel
- (instancetype)initWithProperties:(NSDictionary *)properties
                        setPicture:(void (^)(NSString *, NSNumber *))setPicture
                           command:(void (^)(NSArray<NSString *> *))command
                           dismiss:(void (^)(void))dismiss;
@property(readonly) NSView *initialKeyView;
- (void)refreshProperty:(NSString *)name;
@end
