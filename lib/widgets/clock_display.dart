import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';

/// 매 프레임(60~120Hz) 갱신되는 서버 시각 표시. Ticker를 써서 화면 주사율에 맞춰 그린다.
class ClockDisplay extends StatefulWidget {
  final DateTime? Function() now;
  final DateTime? target;
  final bool compact; // PiP 창에서는 크게, 부가정보 없이

  const ClockDisplay({super.key, required this.now, this.target, this.compact = false});

  @override
  State<ClockDisplay> createState() => _ClockDisplayState();
}

class _ClockDisplayState extends State<ClockDisplay> with SingleTickerProviderStateMixin {
  late final Ticker _ticker = createTicker((_) => setState(() {}))..start();

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  static String _two(int n) => n.toString().padLeft(2, '0');
  static String _three(int n) => n.toString().padLeft(3, '0');

  @override
  Widget build(BuildContext context) {
    final now = widget.now();
    if (now == null) {
      return const Text('동기화 전', style: TextStyle(fontSize: 24));
    }
    final t = now.toLocal();
    final hms = '${_two(t.hour)}:${_two(t.minute)}:${_two(t.second)}';
    final ms = '.${_three(t.millisecond)}';
    const mono = [FontFeature.tabularFigures()];

    final remaining = widget.target?.difference(now);
    final column = Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text.rich(
          TextSpan(children: [
            TextSpan(text: hms),
            TextSpan(text: ms, style: TextStyle(color: Theme.of(context).colorScheme.primary)),
          ]),
          style: TextStyle(
            fontSize: widget.compact ? 40 : 56,
            fontWeight: FontWeight.w700,
            fontFeatures: mono,
          ),
        ),
        if (remaining != null && !remaining.isNegative)
          Text(
            '남은 시간 ${_formatRemaining(remaining)}',
            style: TextStyle(fontSize: widget.compact ? 18 : 22, fontFeatures: mono),
          ),
      ],
    );
    // PiP 창은 작으므로 시:분:초.밀리초가 잘리지 않게 창 크기에 맞춰 통째로 줄인다.
    return widget.compact
        ? Padding(padding: const EdgeInsets.all(6), child: FittedBox(fit: BoxFit.scaleDown, child: column))
        : column;
  }

  static String _formatRemaining(Duration d) {
    final h = d.inHours, m = d.inMinutes % 60, s = d.inSeconds % 60;
    final ms = d.inMilliseconds % 1000;
    return '${h > 0 ? '$h:' : ''}${_two(m)}:${_two(s)}.${_three(ms)}';
  }
}
