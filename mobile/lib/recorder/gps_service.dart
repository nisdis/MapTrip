import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';

enum GpsMode {
  /// No GPS (app in the background, not recording): saves battery.
  off,

  /// For the map while the app is open.
  foreground,

  /// Recording a trip: keeps going with the screen locked. On Android this runs
  /// as a foreground service with a "Recording your trip" notification; on iOS
  /// with background location updates (the blue location pill).
  recording,
}

/// What the page is told, so it can say "Location is off" instead of waiting.
enum GpsStatus {
  /// Not wanted right now (app in the background).
  idle,

  /// GPS is running; fixes come when the phone has one.
  on,

  /// The phone's location is switched off.
  off,

  /// The app isn't allowed to use location.
  denied,
}

/// The parts of the GPS plugin we use (swapped for a fake in tests).
class GpsPlatform {
  const GpsPlatform();

  Future<bool> serviceEnabled() => Geolocator.isLocationServiceEnabled();
  Future<LocationPermission> checkPermission() => Geolocator.checkPermission();
  Future<LocationPermission> requestPermission() =>
      Geolocator.requestPermission();
  Stream<Position> positions(LocationSettings settings) =>
      Geolocator.getPositionStream(locationSettings: settings);

  /// Tells us when the phone's location is switched on or off.
  Stream<ServiceStatus> serviceStatus() => Geolocator.getServiceStatusStream();
}

/// Owns the one GPS stream the app uses.
///
/// If location is off (or fails) when GPS is wanted, it starts again by itself
/// as soon as location is switched on, and on [retry].
class GpsService {
  GpsService(this.onPosition, {this.onStatus, GpsPlatform? platform})
    : _platform = platform ?? const GpsPlatform();

  final void Function(Position) onPosition;
  final void Function(GpsStatus)? onStatus;
  final GpsPlatform _platform;

  StreamSubscription<Position>? _sub;
  StreamSubscription<ServiceStatus>? _serviceSub;
  GpsMode _mode = GpsMode.off;
  GpsStatus _status = GpsStatus.idle;
  bool _asked = false;

  /// Mode changes run one at a time, so two can never start two streams.
  Future<void> _queue = Future.value();

  GpsMode get mode => _mode;
  GpsStatus get status => _status;
  bool get running => _sub != null;

  void _setStatus(GpsStatus s) {
    if (s == _status) return;
    _status = s;
    onStatus?.call(s);
  }

  /// "While using the app" is enough: background recording continues a stream
  /// started in the foreground, so we never ask for "Always".
  Future<GpsStatus> _check() async {
    if (!await _platform.serviceEnabled()) return GpsStatus.off;
    var p = await _platform.checkPermission();
    if (p == LocationPermission.denied && !_asked) {
      _asked = true;
      p = await _platform.requestPermission();
    }
    return p == LocationPermission.whileInUse || p == LocationPermission.always
        ? GpsStatus.on
        : GpsStatus.denied;
  }

  LocationSettings _settings(GpsMode mode) {
    final recording = mode == GpsMode.recording;
    if (Platform.isAndroid) {
      return AndroidSettings(
        accuracy: LocationAccuracy.best,
        distanceFilter: 0,
        intervalDuration: const Duration(seconds: 1),
        foregroundNotificationConfig: recording
            ? const ForegroundNotificationConfig(
                notificationTitle: 'Recording your trip',
                notificationText:
                    'Record My Trip keeps recording while your screen is off.',
                notificationChannelName: 'Trip recording',
                enableWakeLock: true,
                setOngoing: true,
              )
            : null,
      );
    }
    if (Platform.isIOS) {
      return AppleSettings(
        accuracy: LocationAccuracy.bestForNavigation,
        distanceFilter: 0,
        activityType: ActivityType.other,
        pauseLocationUpdatesAutomatically: false,
        allowBackgroundLocationUpdates: recording,
        showBackgroundLocationIndicator: recording,
      );
    }
    return const LocationSettings(
      accuracy: LocationAccuracy.best,
      distanceFilter: 0,
    );
  }

  Future<void> setMode(GpsMode mode) => _run(() => _apply(mode, false));

  /// Try again now (the page asked, e.g. "my location" was tapped).
  Future<void> retry() => _run(() => _apply(_mode, false));

  Future<void> _run(Future<void> Function() job) {
    final next = _queue.then((_) => job());
    _queue = next.catchError((Object e) {
      if (kDebugMode) debugPrint('GPS: $e');
    });
    return _queue;
  }

  Future<void> _apply(GpsMode mode, bool restart) async {
    if (!restart && mode == _mode && (_sub != null || mode == GpsMode.off)) {
      return;
    }
    _mode = mode;
    await _sub?.cancel();
    _sub = null;
    if (mode == GpsMode.off) {
      await _stopWatchingService();
      _setStatus(GpsStatus.idle);
      return;
    }
    _watchService();
    final status = await _check();
    _setStatus(status);
    if (status != GpsStatus.on) return;
    _sub = _platform
        .positions(_settings(mode))
        .listen(
          onPosition,
          onError: (Object e) {
            if (kDebugMode) debugPrint('GPS error: $e');
            _sub = null;
            if (e is LocationServiceDisabledException) {
              _setStatus(GpsStatus.off);
            } else if (e is PermissionDeniedException) {
              _setStatus(GpsStatus.denied);
            }
            // Otherwise it starts again on the next resume / retry / switch-on.
          },
          cancelOnError: true,
        );
  }

  /// While GPS is wanted, start it the moment location is switched on.
  void _watchService() {
    if (_serviceSub != null) return;
    try {
      _serviceSub = _platform.serviceStatus().listen(
        (s) {
          if (_mode == GpsMode.off) return;
          if (s == ServiceStatus.enabled) {
            if (_sub == null) _run(() => _apply(_mode, true));
          } else {
            _setStatus(GpsStatus.off);
          }
        },
        onError: (Object _) {
          _serviceSub = null;
        },
      );
    } catch (_) {
      // Not available on this phone: resume and retry still work.
    }
  }

  Future<void> _stopWatchingService() async {
    await _serviceSub?.cancel();
    _serviceSub = null;
  }

  Future<void> dispose() async {
    await _sub?.cancel();
    _sub = null;
    await _stopWatchingService();
  }
}
