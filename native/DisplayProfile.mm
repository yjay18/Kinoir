#import "DisplayProfile.h"
#import <CoreGraphics/CoreGraphics.h>

static NSString *const profilesKey = @"KinoirDisplayProfiles";
static NSString *const legacyRotation = @"KinoirVideoRotation";

NSString *KinoirDisplayID(NSScreen *screen) {
  NSNumber *number = screen.deviceDescription[@"NSScreenNumber"];
  if (!number) return nil;
  CFUUIDRef uuid = CGDisplayCreateUUIDFromDisplayID(number.unsignedIntValue);
  if (!uuid) return nil;
  NSString *key = CFBridgingRelease(CFUUIDCreateString(NULL, uuid));
  CFRelease(uuid);
  return key;
}

void KinoirSaveDisplayProfile(NSUserDefaults *defaults, NSString *displayID, NSDictionary *profile) {
  if (!displayID) return;
  NSMutableDictionary *profiles = [[defaults dictionaryForKey:profilesKey] mutableCopy] ?: [NSMutableDictionary dictionary];
  profiles[displayID] = profile;
  [defaults setObject:profiles forKey:profilesKey];
}

NSDictionary *KinoirDisplayProfile(NSUserDefaults *defaults, NSString *displayID) {
  NSDictionary *profiles = [defaults dictionaryForKey:profilesKey];
  NSDictionary *saved = displayID ? profiles[displayID] : nil;
  if ([saved isKindOfClass:NSDictionary.class]) return saved;
  // Give the old global rotation to the first identified screen used after upgrading.
  NSInteger angle = [defaults integerForKey:legacyRotation];
  if (displayID && !profiles.count && (angle == 90 || angle == 180 || angle == 270)) {
    NSDictionary *migrated = @{@"video-rotate": @(angle)};
    KinoirSaveDisplayProfile(defaults, displayID, migrated);
    return migrated;
  }
  return @{};
}
