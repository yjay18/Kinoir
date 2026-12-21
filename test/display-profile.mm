#import "../native/DisplayProfile.h"
#include <cassert>

int main() {
  @autoreleasepool {
    NSString *suite = [@"kinoir.test." stringByAppendingString:NSUUID.UUID.UUIDString];
    NSUserDefaults *defaults = [[NSUserDefaults alloc] initWithSuiteName:suite];
    [defaults setInteger:90 forKey:@"KinoirVideoRotation"];
    assert(!KinoirDisplayProfile(defaults, nil).count);
    assert([KinoirDisplayProfile(defaults, @"projector")[@"video-rotate"] integerValue] == 90);
    assert(!KinoirDisplayProfile(defaults, @"laptop").count);
    NSDictionary *projector = @{@"video-rotate": @270, @"panscan": @YES, @"horizontal": @YES, @"vertical": @NO};
    KinoirSaveDisplayProfile(defaults, @"projector", projector);
    KinoirSaveDisplayProfile(defaults, @"laptop", @{@"video-rotate": @0});
    KinoirSaveDisplayProfile(defaults, nil, @{@"video-rotate": @180});
    NSUserDefaults *reopened = [[NSUserDefaults alloc] initWithSuiteName:suite];
    assert([KinoirDisplayProfile(reopened, @"projector") isEqual:projector]);
    assert([KinoirDisplayProfile(reopened, @"laptop")[@"video-rotate"] isEqual:@0]);
    assert(!KinoirDisplayProfile(reopened, @"other").count);
    [defaults removePersistentDomainForName:suite];
  }
}
