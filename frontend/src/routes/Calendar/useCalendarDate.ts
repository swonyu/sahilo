import { useCallback } from 'react';
import { INTERFACE_LANGUAGE } from 'stremio/common/interfaceLanguage';

const useCalendarDate = (profile: Profile) => {
    // Preserve the existing hook signature without applying the saved UI locale.
    void profile;
    const toMonth = useCallback((calendarDate: CalendarDate | CalendarSelectableDate | null, format: 'short' | 'long'): string => {
        if (!calendarDate) return '';

        const date = new Date();
        date.setDate(1);
        date.setMonth(calendarDate.month - 1);

        return date.toLocaleString(INTERFACE_LANGUAGE, {
            month: format,
        });
    }, []);

    const toMonthYear = useCallback((calendarDate: CalendarDate | null): string => {
        if (!calendarDate) return '';

        const date = new Date();
        date.setDate(1);
        date.setMonth(calendarDate.month - 1);
        date.setFullYear(calendarDate.year);

        return date.toLocaleString(INTERFACE_LANGUAGE, {
            month: 'long',
            year: 'numeric',
        });
    }, []);

    const toDayMonth = useCallback((calendarDate: CalendarDate | null): string => {
        if (!calendarDate) return '';

        const date = new Date(calendarDate.year, calendarDate.month - 1, calendarDate.day);

        return date.toLocaleString(INTERFACE_LANGUAGE, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
        });
    }, []);

    return {
        toMonth,
        toMonthYear,
        toDayMonth,
    };
};

export default useCalendarDate;
