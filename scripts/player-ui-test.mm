// Test-only AppKit access in the player process. Capture just its composited video window.
#import <AppKit/AppKit.h>
#import <MediaPlayer/MediaPlayer.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <objc/runtime.h>
#include <node_api.h>

static NSWindow *videoWindow() {
  for (NSWindow *w in NSApp.orderedWindows)
    if (w.isVisible && w.alphaValue > 0 && [w.title hasPrefix:@"kinoir-mpv-embed-"]) return w;
  return nil;
}

static napi_value movePipToDisplay(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value arg;
  uint32_t displayID;
  napi_get_cb_info(env, info, &count, &arg, NULL, NULL);
  NSWindow *w = videoWindow();
  if (count && napi_get_value_uint32(env, arg, &displayID) == napi_ok && w && !w.parentWindow) {
    for (NSScreen *screen in NSScreen.screens) {
      if ([screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue] != displayID) continue;
      NSRect area = screen.visibleFrame;
      [w setFrameOrigin:NSMakePoint(NSMidX(area) - NSWidth(w.frame) / 2, NSMidY(area) - NSHeight(w.frame) / 2)];
      if (!NSPointInRect(NSMakePoint(NSMidX(w.frame), NSMidY(w.frame)), screen.frame)) {
        NSString *message = [NSString stringWithFormat:@"PiP landed at %@ outside destination %@", NSStringFromRect(w.frame), NSStringFromRect(screen.frame)];
        napi_throw_error(env, NULL, message.UTF8String);
      }
      return NULL;
    }
  }
  napi_throw_error(env, NULL, "Floating test window or destination display unavailable");
  return NULL;
}

static napi_value capture(napi_env env, napi_callback_info info) {
  NSWindow *window = videoWindow();
  if (!window) { napi_throw_error(env, NULL, "No visible player window"); return NULL; }
  CGWindowID windowID = (CGWindowID)window.windowNumber;
  napi_deferred deferred;
  napi_value promise;
  napi_create_promise(env, &deferred, &promise);
  void (^finish)(NSData *, NSString *) = ^(NSData *png, NSString *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      napi_handle_scope scope;
      napi_open_handle_scope(env, &scope);
      napi_value result;
      if (png) {
        napi_create_buffer_copy(env, png.length, png.bytes, NULL, &result);
        napi_resolve_deferred(env, deferred, result);
      } else {
        napi_create_string_utf8(env, error.UTF8String, NAPI_AUTO_LENGTH, &result);
        napi_reject_deferred(env, deferred, result);
      }
      napi_close_handle_scope(env, scope);
    });
  };
  if (@available(macOS 14.4, *)) {
    [SCShareableContent getCurrentProcessShareableContentWithCompletionHandler:^(SCShareableContent *content, NSError *error) {
      for (SCWindow *w in content.windows) {
        if (w.windowID != windowID) continue;
        SCContentFilter *filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:w];
        SCStreamConfiguration *config = [SCStreamConfiguration new];
        config.width = (size_t)w.frame.size.width;
        config.height = (size_t)w.frame.size.height;
        config.showsCursor = NO;
        config.ignoreShadowsSingleWindow = YES;
        config.ignoreGlobalClipSingleWindow = YES;
        [SCScreenshotManager captureImageWithFilter:filter configuration:config completionHandler:^(CGImageRef image, NSError *err) {
          NSData *png = image ? [[[NSBitmapImageRep alloc] initWithCGImage:image] representationUsingType:NSBitmapImageFileTypePNG properties:@{}] : nil;
          finish(png, [NSString stringWithFormat:@"Window capture %@ (on-screen %d, size %@)", err, w.isOnScreen, NSStringFromRect(w.frame)]);
        }];
        return;
      }
      finish(nil, error.localizedDescription ?: @"Player window unavailable to capture");
    }];
  } else finish(nil, @"Player UI smoke requires macOS 14.4 or newer");
  return promise;
}

// Exercise the live controls through AppKit target/action and check their hit regions.
static NSControl *findControl(NSView *view, NSString *label) {
  if (view.isHiddenOrHasHiddenAncestor) return nil;
  if ([view isKindOfClass:NSControl.class] && ([view.accessibilityLabel isEqual:label] ||
      ([view isKindOfClass:NSButton.class] && [((NSButton *)view).title isEqual:label]))) return (NSControl *)view;
  for (NSView *child in view.subviews) {
    NSControl *match = findControl(child, label);
    if (match) return match;
  }
  return nil;
}

static NSString *stringArg(napi_env env, napi_value value) {
  char str[256];
  size_t size;
  if (napi_get_value_string_utf8(env, value, str, sizeof(str), &size) != napi_ok) return nil;
  return [NSString stringWithUTF8String:str];
}

// Exercise the handlers we really register, without requiring Accessibility permissions.
typedef MPRemoteCommandHandlerStatus (^MediaHandler)(MPRemoteCommandEvent *);
static char mediaHandlerKey;
static id (*addMediaTarget)(MPRemoteCommand *, SEL, MediaHandler);
static id recordMediaTarget(MPRemoteCommand *command, SEL selector, MediaHandler handler) {
  objc_setAssociatedObject(command, &mediaHandlerKey, handler, OBJC_ASSOCIATION_COPY_NONATOMIC);
  return addMediaTarget(command, selector, handler);
}

static napi_value mediaCommand(napi_env env, napi_callback_info info) {
  size_t count = 1; napi_value argument;
  napi_get_cb_info(env, info, &count, &argument, NULL, NULL);
  MPRemoteCommandCenter *center = MPRemoteCommandCenter.sharedCommandCenter;
  NSDictionary *commands = @{@"play": center.playCommand, @"pause": center.pauseCommand,
    @"toggle": center.togglePlayPauseCommand, @"next": center.nextTrackCommand};
  MPRemoteCommand *command = commands[stringArg(env, argument)];
  MediaHandler handler = objc_getAssociatedObject(command, &mediaHandlerKey);
  if (!command.enabled || !handler || handler(nil) != MPRemoteCommandHandlerStatusSuccess)
    napi_throw_error(env, NULL, "Media command unavailable");
  return NULL;
}

static napi_value nowPlaying(napi_env env, napi_callback_info info) {
  MPNowPlayingInfoCenter *center = MPNowPlayingInfoCenter.defaultCenter;
  NSDictionary *metadata = center.nowPlayingInfo;
  NSDictionary *snapshot = @{
    @"title": metadata[MPMediaItemPropertyTitle] ?: NSNull.null,
    @"episode": metadata[MPMediaItemPropertyArtist] ?: NSNull.null,
    @"position": metadata[MPNowPlayingInfoPropertyElapsedPlaybackTime] ?: NSNull.null,
    @"rate": metadata[MPNowPlayingInfoPropertyPlaybackRate] ?: NSNull.null,
    @"duration": metadata[MPMediaItemPropertyPlaybackDuration] ?: NSNull.null,
    @"playing": @(center.playbackState == MPNowPlayingPlaybackStatePlaying),
    @"paused": @(center.playbackState == MPNowPlayingPlaybackStatePaused),
    @"next": @(MPRemoteCommandCenter.sharedCommandCenter.nextTrackCommand.enabled)
  };
  NSData *json = [NSJSONSerialization dataWithJSONObject:snapshot options:0 error:nil];
  napi_value result;
  napi_create_string_utf8(env, (const char *)json.bytes, json.length, &result);
  return result;
}

static napi_value hoverTimeline(napi_env env, napi_callback_info info) {
  size_t count = 1; napi_value arg;
  napi_get_cb_info(env, info, &count, &arg, NULL, NULL);
  NSWindow *w = videoWindow();
  NSControl *slider = findControl(w.contentView, @"Playback position");
  if (!slider) { napi_throw_error(env, NULL, "Missing timeline"); return NULL; }
  double fraction = 0;
  napi_get_value_double(env, arg, &fraction);
  NSPoint location = [slider convertPoint:NSMakePoint(NSWidth(slider.bounds) * fraction, NSMidY(slider.bounds)) toView:nil];
  NSEvent *event = [NSEvent mouseEventWithType:NSEventTypeMouseMoved location:location modifierFlags:0 timestamp:0
    windowNumber:w.windowNumber context:nil eventNumber:0 clickCount:0 pressure:0];
  [slider mouseMoved:event];
  return NULL;
}

static napi_value control(napi_env env, napi_callback_info info) {
  size_t count = 2;
  napi_value args[2], result;
  napi_get_cb_info(env, info, &count, args, NULL, NULL);
  NSString *label = stringArg(env, args[0]);
  NSView *root = videoWindow().contentView;
  NSControl *c = findControl(root, label);
  if (!c) { napi_throw_error(env, NULL, [@"Missing control: " stringByAppendingString:label].UTF8String); return NULL; }
  NSSegmentedControl *segments = [c isKindOfClass:NSSegmentedControl.class] ? (NSSegmentedControl *)c : nil;
  NSPopUpButton *popup = [c isKindOfClass:NSPopUpButton.class] ? (NSPopUpButton *)c : nil;
  NSButton *btn = [c isKindOfClass:NSButton.class] ? (NSButton *)c : nil;
  if (count > 1) {
    NSString *value = stringArg(env, args[1]);
    [c scrollRectToVisible:c.bounds];
    [root layoutSubtreeIfNeeded];
    NSRect rect = [c convertRect:c.bounds toView:root];
    NSView *hit = [root hitTest:NSMakePoint(NSMidX(rect), NSMidY(rect))];
    if (!c.enabled || !(hit == c || [hit isDescendantOf:c])) {
      napi_throw_error(env, NULL, [@"Unreachable control: " stringByAppendingString:label].UTF8String);
      return NULL;
    }
    if (segments) {
      NSInteger index = 0;
      while (index < segments.segmentCount && ![[segments labelForSegment:index] isEqual:value]) index++;
      if (index == segments.segmentCount) { napi_throw_error(env, NULL, "Unknown segment"); return NULL; }
      segments.selectedSegment = index;
    } else if (popup.pullsDown) {
      uint32_t length = 0;
      napi_get_array_length(env, args[1], &length);
      NSMenu *menu = popup.menu;
      // Open the real pull-down so AppKit requests its contents. Close tracking
      // before dispatching the chosen item's normal action on the main thread.
      NSTimer *dismiss = [NSTimer timerWithTimeInterval:0.25 repeats:NO block:^(NSTimer *) { [menu cancelTracking]; }];
      [NSRunLoop.mainRunLoop addTimer:dismiss forMode:NSRunLoopCommonModes];
      [popup performClick:nil];
      [dismiss invalidate];
      NSMenuItem *item = nil;
      for (uint32_t i = 0; i < length; ++i) {
        napi_value title;
        napi_get_element(env, args[1], i, &title);
        NSString *name = stringArg(env, title);
        item = [menu itemWithTitle:name];
        if (!item) {
          NSString *error = [NSString stringWithFormat:@"Missing menu item %@ in %@", name, [menu.itemArray valueForKey:@"title"]];
          napi_throw_error(env, NULL, error.UTF8String); return NULL;
        }
        if (i + 1 < length) menu = item.submenu;
      }
      if (!item.enabled || !item.action) { napi_throw_error(env, NULL, "Missing or disabled navigation item"); return NULL; }
      [menu performActionForItemAtIndex:[menu indexOfItem:item]];
      return NULL;
    } else if (popup) {
      if (![popup itemWithTitle:value]) { napi_throw_error(env, NULL, "Missing menu item"); return NULL; }
      [popup selectItemWithTitle:value];
    } else if (!btn) c.doubleValue = value.doubleValue;
    if (btn && !popup) [btn performClick:nil]; else [c sendAction:c.action to:c.target];
  }
  NSString *value = segments ? (segments.selectedSegment < 0 ? @"" : [segments labelForSegment:segments.selectedSegment]) :
    popup ? popup.titleOfSelectedItem : btn ? @(btn.state).stringValue : c.stringValue;
  napi_create_string_utf8(env, value.UTF8String ?: "", NAPI_AUTO_LENGTH, &result);
  return result;
}

// The smoke runs under Electron's bundle ID. Restore both defaults after exercising the controls.
static NSDictionary *originalPictureDefaults;
static napi_value restorePictureDefaults(napi_env env, napi_callback_info info) {
  NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
  for (NSString *key in @[@"KinoirVideoRotation", @"KinoirDisplayProfiles"]) {
    if (originalPictureDefaults[key]) [defaults setObject:originalPictureDefaults[key] forKey:key];
    else [defaults removeObjectForKey:key];
  }
  return NULL;
}

static napi_value setupPictureDefaults(napi_env env, napi_callback_info info) {
  NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
  originalPictureDefaults = [defaults persistentDomainForName:NSBundle.mainBundle.bundleIdentifier];
  [defaults removeObjectForKey:@"KinoirDisplayProfiles"];
  [defaults setInteger:90 forKey:@"KinoirVideoRotation"];
  return NULL;
}

NAPI_MODULE_INIT() {
  Method addTarget = class_getInstanceMethod(MPRemoteCommand.class, @selector(addTargetWithHandler:));
  addMediaTarget = (decltype(addMediaTarget))method_setImplementation(addTarget, (IMP)recordMediaTarget);
  napi_value preference;
  napi_get_boolean(env, NSWindow.userTabbingPreference == NSWindowUserTabbingPreferenceAlways, &preference);
  napi_set_named_property(env, exports, "prefersTabsAlways", preference);
  napi_property_descriptor p[] = {
    {"capture", NULL, capture, NULL, NULL, NULL, napi_default, NULL},
    {"control", NULL, control, NULL, NULL, NULL, napi_default, NULL},
    {"hoverTimeline", NULL, hoverTimeline, NULL, NULL, NULL, napi_default, NULL},
    {"mediaCommand", NULL, mediaCommand, NULL, NULL, NULL, napi_default, NULL},
    {"nowPlayingJSON", NULL, nowPlaying, NULL, NULL, NULL, napi_default, NULL},
    {"movePipToDisplay", NULL, movePipToDisplay, NULL, NULL, NULL, napi_default, NULL},
    {"restorePictureDefaults", NULL, restorePictureDefaults, NULL, NULL, NULL, napi_default, NULL},
    {"setupPictureDefaults", NULL, setupPictureDefaults, NULL, NULL, NULL, napi_default, NULL}
  };
  napi_define_properties(env, exports, sizeof(p) / sizeof(p[0]), p);
  return exports;
}
