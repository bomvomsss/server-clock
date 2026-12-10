import 'package:floating/floating.dart';
import 'package:flutter/material.dart';

import '../pip/live_activity_service.dart';
import '../pip/pip_service.dart';
import '../services/alarm_scheduler.dart';
import '../services/offset_estimator.dart';
import '../services/server_time_sync.dart';
import '../widgets/clock_display.dart';

/// 자주 쓰는 티켓팅 사이트. 실제 예매 페이지와 같은 서버(도메인)를 넣는 게 중요하다.
const presets = {
  'NOL 티켓(인터파크)': 'https://tickets.interpark.com',
  '멜론티켓': 'https://ticket.melon.com',
  'YES24 티켓': 'https://ticket.yes24.com',
  '티켓링크': 'https://www.ticketlink.co.kr',
};

class HomeScreen extends StatefulWidget {
  final AlarmScheduler alarms;
  const HomeScreen({super.key, required this.alarms});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  final _urlCtrl = TextEditingController(text: presets.values.first);
  final _pip = PipService();
  final _liveActivity = LiveActivityService();
  ServerTimeSync? _sync;
  OffsetEstimate? _estimate;
  DateTime? _target;
  String? _error;
  bool _syncing = false;

  Future<void> _runSync() async {
    setState(() {
      _syncing = true;
      _error = null;
    });
    try {
      var url = _urlCtrl.text.trim();
      if (!url.startsWith('http')) url = 'https://$url';
      _sync?.dispose();
      final sync = ServerTimeSync(Uri.parse(url));
      _sync = sync;
      final est = await sync.sync(onProgress: (e) => setState(() => _estimate = e));
      setState(() => _estimate = est);
      await _pip.enableAutoPip(offsetMs: _deviceOffsetMs(), targetServerTime: _target);
      await _updateLiveActivity();
    } catch (e) {
      setState(() => _error = '$e');
    } finally {
      setState(() => _syncing = false);
    }
  }

  /// 서버시각 - 기기 시계(DateTime.now). iOS 네이티브 PiP 렌더러에 넘긴다.
  double _deviceOffsetMs() =>
      (_sync!.serverNow()!.millisecondsSinceEpoch - DateTime.now().millisecondsSinceEpoch)
          .toDouble();

  Future<void> _pickTarget() async {
    final now = _sync?.serverNow() ?? DateTime.now();
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(now.add(const Duration(minutes: 30))),
    );
    if (time == null || _sync?.serverNow() == null) return;
    var target = DateTime(now.year, now.month, now.day, time.hour, time.minute);
    if (target.isBefore(now)) target = target.add(const Duration(days: 1));
    setState(() => _target = target);
    await widget.alarms.schedule(
      sync: _sync!,
      targetServerTime: target,
      onFire: (d) {
        if (!mounted) return;
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('${d.inMinutes > 0 ? '${d.inMinutes}분' : '${d.inSeconds}초'} 전!')));
      },
    );
    await _pip.enableAutoPip(offsetMs: _deviceOffsetMs(), targetServerTime: target);
    await _updateLiveActivity();
  }

  /// iOS: 잠금화면·다이내믹 아일랜드에도 서버 시계(초 단위)와 남은 시간을 띄운다.
  /// PiP가 막히거나 꺼져 있어도 이건 계속 보인다.
  Future<void> _updateLiveActivity() async {
    final now = _sync?.serverNow();
    if (now == null || !await _liveActivity.isAvailable()) return;
    final site = presets.entries
        .firstWhere((e) => e.value == _urlCtrl.text.trim(),
            orElse: () => MapEntry(Uri.parse(_sync!.target.toString()).host, ''))
        .key;
    await _liveActivity.startOrUpdate(
      siteName: site,
      serverNow: now,
      deviceOffsetMs: _deviceOffsetMs(),
      uncertaintyMs: _estimate?.uncertaintyMs ?? 0,
      targetServerTime: _target,
    );
  }

  @override
  Widget build(BuildContext context) {
    final clock = ClockDisplay(now: () => _sync?.serverNow(), target: _target);

    // Android PiP 창에서는 시계만 크게 보여준다.
    return PiPSwitcher(
      childWhenEnabled: Scaffold(
        body: Center(child: ClockDisplay(now: () => _sync?.serverNow(), target: _target, compact: true)),
      ),
      childWhenDisabled: Scaffold(
        appBar: AppBar(title: const Text('서버 시계')),
        body: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            Wrap(
              spacing: 8,
              children: [
                for (final e in presets.entries)
                  ActionChip(label: Text(e.key), onPressed: () => _urlCtrl.text = e.value),
              ],
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _urlCtrl,
              keyboardType: TextInputType.url,
              decoration: const InputDecoration(labelText: '서버 주소', border: OutlineInputBorder()),
            ),
            const SizedBox(height: 12),
            FilledButton(
              onPressed: _syncing ? null : _runSync,
              child: Text(_syncing ? '측정 중…' : '서버 시간 측정'),
            ),
            const SizedBox(height: 32),
            Center(child: clock),
            if (_estimate != null)
              Center(
                child: Text(
                  '오차 ±${_estimate!.uncertaintyMs.toStringAsFixed(0)}ms · '
                  '내 기기보다 ${(_deviceOffsetMsSafe() / 1000).toStringAsFixed(3)}초 ${_deviceOffsetMsSafe() >= 0 ? '빠름' : '느림'}',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Text(_error!, style: const TextStyle(color: Colors.red)),
              ),
            const SizedBox(height: 32),
            OutlinedButton.icon(
              onPressed: _sync?.serverNow() == null ? null : _pickTarget,
              icon: const Icon(Icons.alarm),
              label: Text(_target == null ? '목표 시각 설정 (10분·5분·1분·10초 전 알림)' : '목표: ${TimeOfDay.fromDateTime(_target!).format(context)}'),
            ),
            const SizedBox(height: 8),
            OutlinedButton.icon(
              onPressed: _sync?.serverNow() == null ? null : () => _pip.enterNow(offsetMs: _deviceOffsetMs()),
              icon: const Icon(Icons.picture_in_picture_alt),
              label: const Text('PiP로 띄우기'),
            ),
          ],
        ),
      ),
    );
  }

  double _deviceOffsetMsSafe() => _sync?.serverNow() == null ? 0 : _deviceOffsetMs();

  @override
  void dispose() {
    _sync?.dispose();
    super.dispose();
  }
}
