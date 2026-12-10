#import <UIKit/UIKit.h>
#include <stdbool.h>

typedef void (*TripExportCompletion)(void *, bool);

@interface TripSchedulePicker : NSObject <UIDocumentPickerDelegate>
@property(nonatomic) void *context;
@property(nonatomic) TripExportCompletion completion;
@end

// UIKit holds the document picker delegate weakly.
static TripSchedulePicker *activePicker;

@implementation TripSchedulePicker

- (void)finish {
    self.completion(self.context, true);
    activePicker = nil;
}

- (void)documentPicker:(UIDocumentPickerViewController *)controller
    didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
    [self finish];
}

- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller {
    [self finish];
}

@end

void trip_export_schedule(const char *path, void *context, TripExportCompletion completion) {
    NSURL *file = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
    dispatch_async(dispatch_get_main_queue(), ^{
        UIViewController *presenter = nil;
        for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
            if (scene.activationState == UISceneActivationStateForegroundActive &&
                [scene isKindOfClass:UIWindowScene.class]) {
                for (UIWindow *window in ((UIWindowScene *)scene).windows) {
                    if (window.isKeyWindow) {
                        presenter = window.rootViewController;
                        break;
                    }
                }
                if (presenter) break;
            }
        }
        while (presenter.presentedViewController) {
            presenter = presenter.presentedViewController;
        }
        if (!presenter || activePicker) {
            completion(context, false);
            return;
        }

        activePicker = [TripSchedulePicker new];
        activePicker.context = context;
        activePicker.completion = completion;
        UIDocumentPickerViewController *picker =
            [[UIDocumentPickerViewController alloc] initForExportingURLs:@[file] asCopy:YES];
        picker.delegate = activePicker;
        picker.modalInPresentation = YES;
        [presenter presentViewController:picker animated:YES completion:nil];
    });
}
