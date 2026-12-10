import 'package:flutter/material.dart';

import 'screens/home_screen.dart';
import 'services/alarm_scheduler.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final alarms = AlarmScheduler();
  await alarms.init();
  runApp(ServerClockApp(alarms: alarms));
}

class ServerClockApp extends StatelessWidget {
  final AlarmScheduler alarms;
  const ServerClockApp({super.key, required this.alarms});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: '서버 시계',
      theme: ThemeData(colorSchemeSeed: Colors.indigo, useMaterial3: true),
      darkTheme: ThemeData(
          colorSchemeSeed: Colors.indigo, brightness: Brightness.dark, useMaterial3: true),
      home: HomeScreen(alarms: alarms),
    );
  }
}
