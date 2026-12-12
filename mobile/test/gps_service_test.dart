import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:record_my_trip/recorder/gps_service.dart';

class FakeGps extends GpsPlatform {
  bool enabled = false;
  LocationPermission permission = LocationPermission.whileInUse;
  int streams = 0;
  int open = 0;
  final service = StreamController<ServiceStatus>.broadcast();
  final positionsOut = <StreamController<Position>>[];

  @override
  Future<bool> serviceEnabled() async => enabled;
  @override
  Future<LocationPermission> checkPermission() async => permission;
  @override
  Future<LocationPermission> requestPermission() async => permission;
  @override
  Stream<ServiceStatus> serviceStatus() => service.stream;
  @override
  Stream<Position> positions(LocationSettings settings) {
    streams++;
    late final StreamController<Position> c;
    c = StreamController<Position>(
      onListen: () => open++,
      onCancel: () => open--,
    );
    positionsOut.add(c);
    return c.stream;
  }
}

Future<void> settle() => Future<void>.delayed(Duration.zero);

void main() {
  late FakeGps fake;
  late List<GpsStatus> statuses;
  late GpsService gps;

  setUp(() {
    fake = FakeGps();
    statuses = [];
    gps = GpsService((_) {}, onStatus: statuses.add, platform: fake);
  });

  test('starts by itself when location is switched on', () async {
    await gps.setMode(GpsMode.foreground);
    expect(gps.running, isFalse);
    expect(statuses, [GpsStatus.off]);

    fake.enabled = true;
    fake.service.add(ServiceStatus.enabled);
    await settle();
    await gps.retry(); // waits for the queued restart

    expect(gps.running, isTrue);
    expect(fake.open, 1);
    expect(statuses, [GpsStatus.off, GpsStatus.on]);
  });

  test('retry starts GPS once location is on', () async {
    await gps.setMode(GpsMode.foreground);
    fake.enabled = true;
    await gps.retry();
    expect(gps.running, isTrue);
    expect(gps.status, GpsStatus.on);
  });

  test('says when location is not allowed', () async {
    fake.enabled = true;
    fake.permission = LocationPermission.deniedForever;
    await gps.setMode(GpsMode.foreground);
    expect(gps.running, isFalse);
    expect(gps.status, GpsStatus.denied);
  });

  test('calls at the same moment start only one stream', () async {
    fake.enabled = true;
    await Future.wait([
      gps.setMode(GpsMode.foreground),
      gps.setMode(GpsMode.foreground),
      gps.retry(),
    ]);
    expect(fake.streams, 1);
    expect(fake.open, 1);
  });

  test('switching location off mid-way is reported, and on again restarts', () async {
    fake.enabled = true;
    await gps.setMode(GpsMode.foreground);
    fake.positionsOut.last.addError(const LocationServiceDisabledException());
    await settle();
    expect(gps.running, isFalse);
    expect(gps.status, GpsStatus.off);

    fake.service.add(ServiceStatus.enabled);
    await settle();
    await gps.retry();
    expect(gps.running, isTrue);
    expect(gps.status, GpsStatus.on);
  });

  test('background stops GPS and the location watch', () async {
    fake.enabled = true;
    await gps.setMode(GpsMode.foreground);
    await gps.setMode(GpsMode.off);
    expect(fake.open, 0);
    expect(gps.status, GpsStatus.idle);
    expect(fake.service.hasListener, isFalse);
  });
}
