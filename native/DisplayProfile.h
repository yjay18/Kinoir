#import <AppKit/AppKit.h>

NSString *KinoirDisplayID(NSScreen *screen);
NSDictionary *KinoirDisplayProfile(NSUserDefaults *defaults, NSString *displayID);
void KinoirSaveDisplayProfile(NSUserDefaults *defaults, NSString *displayID, NSDictionary *profile);
