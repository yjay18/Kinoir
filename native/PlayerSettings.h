#import <AppKit/AppKit.h>

NSInteger KinoirSavedRotation(void);
NSColor *KinoirPlayerAccent(void);

@interface KinoirPlayerPanel : NSView
@end

@interface KinoirPlayerSettings : KinoirPlayerPanel
- (instancetype)initWithProperties:(NSDictionary *)properties
                   shaderDirectory:(NSString *)directory
                           command:(void (^)(NSArray<NSString *> *))command
                           dismiss:(void (^)(void))dismiss;
@property(readonly) NSView *initialKeyView;
- (void)refreshProperty:(NSString *)name;
@end
