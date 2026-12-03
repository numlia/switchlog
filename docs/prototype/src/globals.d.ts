export {};

declare global {
  type SegmentKind = 'task' | 'interrupt';
  interface ClosedSegment {
    id: number;
    name: string;
    kind: SegmentKind;
    start: number;
    end: number;
  }
  interface LiveSegment extends Omit<ClosedSegment, 'id' | 'end'> {
    id: 'live';
    end: null;
  }
  interface ReportRow extends Omit<ClosedSegment, 'id'> {
    id: number | 'live';
    duration: number;
    running: boolean;
  }
  interface DayWindow { start: number; end: number }

  var DayReview: {
    dayWindow(now: number): DayWindow;
    clockLabel(timestamp: number, dayStart: number): string;
    summarize(records: (LiveSegment | ClosedSegment)[], now: number): {
      day: DayWindow;
      rows: ReportRow[];
      ranked: { name: string; duration: number }[];
      total: number;
    };
    example(): { records: ClosedSegment[]; activeStart: number; now: number };
  };
  var InterruptDemo: {
    snapshot(): {
      records: ClosedSegment[];
      currentSegment: LiveSegment;
      now: number;
      taskName: string;
      interrupted: boolean;
    };
    openEditor(id: number): void;
  } | undefined;
  var DayReport: {
    render(): void;
    setView(view: string): void;
  } | undefined;
}
