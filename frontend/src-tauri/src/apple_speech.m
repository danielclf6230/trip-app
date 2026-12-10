#import <AVFoundation/AVFoundation.h>
#import <Speech/Speech.h>
#import <TargetConditionals.h>

typedef void (*SpeechCompletion)(void *, const char *, const char *);

API_AVAILABLE(macos(10.15))
@interface TripSpeechSession : NSObject
@property(nonatomic) uint64_t identifier;
@property(nonatomic) void *context;
@property(nonatomic) SpeechCompletion completion;
@property(nonatomic, strong) SFSpeechRecognizer *recognizer;
@property(nonatomic, strong) SFSpeechAudioBufferRecognitionRequest *request;
@property(nonatomic, strong) SFSpeechRecognitionTask *task;
@property(nonatomic, strong) AVAudioEngine *engine;
@property(nonatomic, copy) NSString *transcript;
@property(nonatomic) BOOL hasTap;
@property(nonatomic) BOOL stopping;
@property(nonatomic) BOOL audioSessionActive;
@end

@implementation TripSpeechSession
@end

static TripSpeechSession *activeSpeech API_AVAILABLE(macos(10.15));
static uint64_t lastSpeechID;
static NSString *const noSpeech = @"No speech was heard. Try again.";

API_AVAILABLE(macos(10.15))
static void stopCapture(TripSpeechSession *session) {
    [session.engine stop];
    if (session.hasTap) {
        [session.engine.inputNode removeTapOnBus:0];
        session.hasTap = NO;
    }
}

API_AVAILABLE(macos(10.15))
static void completeSpeech(TripSpeechSession *session, NSString *text, NSString *error) {
    if (activeSpeech != session) return;
    activeSpeech = nil;
    stopCapture(session);
    [session.task cancel];
    session.task = nil;
#if TARGET_OS_IOS
    if (session.audioSessionActive) {
        [[AVAudioSession sharedInstance] setActive:NO
                                      withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation
                                            error:NULL];
    }
#endif
    session.completion(session.context, (text ?: @"").UTF8String, error.UTF8String);
}

API_AVAILABLE(macos(10.15))
static void finishSpeech(TripSpeechSession *session) {
    if (activeSpeech != session || session.stopping) return;
    if (!session.task) {
        completeSpeech(session, @"", nil);
        return;
    }
    session.stopping = YES;
    stopCapture(session);
    [session.request endAudio];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        completeSpeech(session, session.transcript, session.transcript.length ? nil : noSpeech);
    });
}

API_AVAILABLE(macos(10.15))
static void startCapture(TripSpeechSession *session, NSString *locale) {
    session.recognizer = [[SFSpeechRecognizer alloc] initWithLocale:[NSLocale localeWithLocaleIdentifier:locale]];
    if (!session.recognizer || !session.recognizer.available) {
        completeSpeech(session, nil, @"Speech recognition is unavailable for this language right now.");
        return;
    }
#if TARGET_OS_IOS
    AVAudioSession *audioSession = [AVAudioSession sharedInstance];
    if (![audioSession setCategory:AVAudioSessionCategoryPlayAndRecord mode:AVAudioSessionModeDefault
                           options:AVAudioSessionCategoryOptionDefaultToSpeaker error:NULL] ||
        ![audioSession setActive:YES error:NULL]) {
        completeSpeech(session, nil, @"Couldn’t access the microphone. Try again.");
        return;
    }
    session.audioSessionActive = YES;
#endif
    session.engine = [[AVAudioEngine alloc] init];
    AVAudioInputNode *input = session.engine.inputNode;
    AVAudioFormat *format = [input outputFormatForBus:0];
    if (!format.sampleRate || !format.channelCount) {
        completeSpeech(session, nil, @"No microphone input was found.");
        return;
    }
    SFSpeechAudioBufferRecognitionRequest *request = [[SFSpeechAudioBufferRecognitionRequest alloc] init];
    request.shouldReportPartialResults = YES;
    session.request = request;
    // Keep the audio tap compatible with the app’s older OS deployment targets.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    [input installTapOnBus:0 bufferSize:1024 format:format block:^(AVAudioPCMBuffer *buffer, AVAudioTime *__unused when) {
        [request appendAudioPCMBuffer:buffer];
    }];
#pragma clang diagnostic pop
    session.hasTap = YES;
    if (![session.engine startAndReturnError:NULL]) {
        completeSpeech(session, nil, @"Couldn’t start the microphone. Try again.");
        return;
    }

    __weak TripSpeechSession *weakSession = session;
    session.task = [session.recognizer recognitionTaskWithRequest:request
                                                     resultHandler:^(SFSpeechRecognitionResult *result, NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            TripSpeechSession *current = weakSession;
            if (!current || activeSpeech != current) return;
            if (result.bestTranscription.formattedString.length) {
                current.transcript = result.bestTranscription.formattedString;
            }
            if (result.isFinal || error) {
                NSString *message = error ? @"Couldn’t recognize speech. Try again." : noSpeech;
                completeSpeech(current, current.transcript, current.transcript.length ? nil : message);
            }
        });
    }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        TripSpeechSession *current = weakSession;
        if (current) finishSpeech(current);
    });
}

API_AVAILABLE(macos(10.15))
static void recognizeSpeech(uint64_t identifier, NSString *locale, void *context, SpeechCompletion completion) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (identifier <= lastSpeechID) {
            completion(context, "", NULL);
            return;
        }
        lastSpeechID = identifier;
        if (activeSpeech) completeSpeech(activeSpeech, @"", nil);

        TripSpeechSession *session = [[TripSpeechSession alloc] init];
        session.identifier = identifier;
        session.context = context;
        session.completion = completion;
        activeSpeech = session;

        [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (activeSpeech != session) return;
                if (status != SFSpeechRecognizerAuthorizationStatusAuthorized) {
                    completeSpeech(session, nil, @"Allow speech recognition for Trip Tools in system settings.");
                    return;
                }
                void (^microphonePermission)(BOOL) = ^(BOOL allowed) {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        if (activeSpeech != session) return;
                        if (allowed) startCapture(session, locale);
                        else completeSpeech(session, nil, @"Allow microphone access for Trip Tools in system settings.");
                    });
                };
#if TARGET_OS_IOS
                if (@available(iOS 17.0, *)) {
                    [AVAudioApplication requestRecordPermissionWithCompletionHandler:microphonePermission];
                } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
                    [[AVAudioSession sharedInstance] requestRecordPermission:microphonePermission];
#pragma clang diagnostic pop
                }
#else
                [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:microphonePermission];
#endif
            });
        }];
    });
}

bool trip_speech_available(void) {
    if (@available(macOS 10.15, *)) return true;
    return false;
}

void trip_recognize_speech(uint64_t identifier, const char *language, void *context, SpeechCompletion completion) {
    if (@available(macOS 10.15, *)) {
        recognizeSpeech(identifier, [NSString stringWithUTF8String:language], context, completion);
    } else {
        completion(context, NULL, "Speech recognition requires macOS 10.15 or newer.");
    }
}

void trip_finish_speech(uint64_t identifier, bool cancel) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (@available(macOS 10.15, *)) {
            if (identifier > lastSpeechID) lastSpeechID = identifier;
            TripSpeechSession *session = activeSpeech;
            if (!session || session.identifier != identifier) return;
            if (cancel) completeSpeech(session, @"", nil);
            else finishSpeech(session);
        }
    });
}
