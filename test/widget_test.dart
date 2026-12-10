// flutter create 가 만드는 기본 카운터 테스트(MyApp 참조)를 대신하는 화면 테스트.
// 이 파일이 있으면 flutter create 가 덮어쓰지 않는다.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:server_clock/widgets/clock_display.dart';

void main() {
  testWidgets('동기화 전에는 안내 문구를 보여준다', (tester) async {
    await tester.pumpWidget(MaterialApp(home: ClockDisplay(now: () => null)));
    expect(find.text('동기화 전'), findsOneWidget);
  });

  testWidgets('서버 시각을 시:분:초.밀리초로, 남은 시간을 밀리초까지 보여준다', (tester) async {
    final now = DateTime(2026, 12, 10, 19, 59, 58, 123);
    final target = DateTime(2026, 12, 10, 20, 0, 0);
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(body: ClockDisplay(now: () => now, target: target)),
    ));
    expect(find.textContaining('19:59:58.123', findRichText: true), findsOneWidget);
    expect(find.text('남은 시간 00:01.877'), findsOneWidget);
  });

  testWidgets('PiP용 작은 창에서도 넘치지 않는다', (tester) async {
    final now = DateTime(2026, 12, 10, 19, 59, 58, 123);
    await tester.pumpWidget(MaterialApp(
      home: Center(
        child: SizedBox(width: 200, height: 112, // 16:9 PiP 창
            child: ClockDisplay(now: () => now, target: now.add(const Duration(hours: 1)), compact: true)),
      ),
    ));
    expect(tester.takeException(), isNull);
  });
}
