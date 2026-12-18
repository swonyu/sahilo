// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { useCore } = require('stremio/core');

const CoreSuspenderContext = React.createContext(null);

CoreSuspenderContext.displayName = 'CoreSuspenderContext';

function wrapPromise(promise) {
    let status = 'pending';
    let result;
    const suspender = promise.then(
        (resp) => {
            status = 'success';
            result = resp;
        },
        (error) => {
            status = 'error';
            result = error;
        }
    );
    return {
        read() {
            if (status === 'pending') {
                throw suspender;
            } else if (status === 'error') {
                throw result;
            } else if (status === 'success') {
                return result;
            }
        }
    };
}

const useCoreSuspender = () => {
    return React.useContext(CoreSuspenderContext);
};

// eslint-disable-next-line @typescript-eslint/no-empty-function
const withCoreSuspender = (Component, Fallback = () => { }) => {
    return function CoreSuspender(props) {
        const core = useCore();
        const parentSuspender = useCoreSuspender();
        const [render, setRender] = React.useState(parentSuspender === null);
        const { transport } = core;
        const suspender = React.useMemo(() => {
            const states = new Map();
            const streams = new Map();
            return {
                getState(model) {
                    if (!states.has(model)) {
                        states.set(model, wrapPromise(transport.getState(model)));
                    }
                    return states.get(model).read();
                },
                decodeStream(stream) {
                    if (!streams.has(stream)) {
                        streams.set(stream, wrapPromise(transport.decodeStream(stream)));
                    }
                    return streams.get(stream).read();
                }
            };
        }, [transport]);
        React.useLayoutEffect(() => {
            if (!render) {
                setRender(true);
            }
        }, [render]);
        return render ?
            <React.Suspense fallback={<Fallback {...props} />}>
                <CoreSuspenderContext.Provider value={suspender}>
                    <Component {...props} />
                </CoreSuspenderContext.Provider>
            </React.Suspense>
            :
            null;
    };
};

module.exports = { withCoreSuspender, useCoreSuspender };
