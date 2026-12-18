// Copyright (C) 2017-2026 Smart code 203358507

import { useMemo } from 'react';
import useModelState from 'stremio/common/useModelState';

const modelDependencies = ['ctx'];

const useBoardCatalogs = (all: boolean): BoardCatalogs => {
    const action = useMemo(() => ({
        action: 'Load',
        args: {
            model: 'BoardCatalogs',
            args: { all },
        },
    }), [all]);
    return useModelState({ model: 'board_catalogs', action, deps: modelDependencies }) as BoardCatalogs;
};

export default useBoardCatalogs;
