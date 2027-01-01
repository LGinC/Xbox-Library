use super::*;
use futures_util::future::{AbortHandle, Abortable};
use std::{
    cell::Cell,
    rc::Rc,
    task::{Context, Poll, Waker},
};

fn region(name: &str, uri: &str) -> StreamEndpoint {
    StreamEndpoint {
        name: name.into(),
        base_uri: uri.into(),
    }
}

#[test]
fn accepts_only_trusted_credential_free_origins() {
    let valid = endpoints(vec![region(
        "east",
        "https://east.gssv-play-prod.xboxlive.com/v2/login?x=1",
    )])
    .unwrap();
    assert_eq!(
        valid[0].base_uri,
        "https://east.gssv-play-prod.xboxlive.com/"
    );
    for url in [
        "http://east.gssv-play-prod.xboxlive.com/",
        "https://gssv-play-prod.xboxlive.com/",
        "https://east.gssv-play-prod.xboxlive.com.evil.example/",
        "https://east.gssv-play-prod.xboxlive.com@evil.example/",
        "https://user@east.gssv-play-prod.xboxlive.com/",
        "https://@east.gssv-play-prod.xboxlive.com/",
        "https://east.gssv-play-prod.xboxlive.com:444/",
        "https://127.0.0.1/",
    ] {
        assert!(endpoints(vec![region("east", url)]).is_err(), "{url}");
    }
    assert!(
        endpoints(vec![region(
            "bad name",
            "https://east.gssv-play-prod.xboxlive.com/"
        )])
        .is_err()
    );
    assert!(
        endpoints(vec![
            region(
                "east",
                "https://east.gssv-play-prod.xboxlive.com/"
            );
            65
        ])
        .is_err()
    );
    assert!(
        endpoints(vec![
            region("east", "https://east.gssv-play-prod.xboxlive.com/"),
            region("EAST", "https://east.gssv-play-prod.xboxlive.com/")
        ])
        .is_err()
    );
}

#[test]
fn sorts_low_latency_first_and_failures_last() {
    let mut rows = vec![
        StreamLatency {
            name: "z".into(),
            latency: None,
        },
        StreamLatency {
            name: "b".into(),
            latency: Some(35.0),
        },
        StreamLatency {
            name: "a".into(),
            latency: Some(35.0),
        },
        StreamLatency {
            name: "fast".into(),
            latency: Some(12.0),
        },
    ];
    sort(&mut rows);
    assert_eq!(
        rows.iter().map(|row| row.name.as_str()).collect::<Vec<_>>(),
        ["fast", "a", "b", "z"]
    );
}

#[test]
fn rejects_invalid_sample_measurements() {
    assert_eq!(valid_sample(Some(12.5)), Some(12.5));
    for value in [f64::NAN, f64::INFINITY, -0.1, 30_001.0] {
        assert!(valid_sample(Some(value)).is_none());
    }
    assert!(valid_sample(None).is_none());
}

struct Pending(Rc<Cell<usize>>);

impl Future for Pending {
    type Output = Result<StreamLatency, String>;
    fn poll(self: std::pin::Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Self::Output> {
        Poll::Pending
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.0.set(self.0.get() + 1);
    }
}

#[test]
fn cancellation_drops_in_flight_probes_without_publishing() {
    let started = Rc::new(Cell::new(0));
    let dropped = Rc::new(Cell::new(0));
    let updates = Rc::new(Cell::new(0));
    let (handle, registration) = AbortHandle::new_pair();
    let rows = (0..6)
        .map(|index| {
            region(
                &format!("r{index}"),
                "https://east.gssv-play-prod.xboxlive.com/",
            )
        })
        .collect();
    let mut future = Box::pin(Abortable::new(
        measure_all(
            rows,
            |_| {
                started.set(started.get() + 1);
                Pending(dropped.clone())
            },
            |_| updates.set(updates.get() + 1),
        ),
        registration,
    ));
    let mut context = Context::from_waker(Waker::noop());
    assert!(future.as_mut().poll(&mut context).is_pending());
    assert_eq!(started.get(), 4);
    handle.abort();
    assert!(matches!(
        future.as_mut().poll(&mut context),
        Poll::Ready(Err(_))
    ));
    drop(future);
    assert_eq!(dropped.get(), 4);
    assert_eq!(updates.get(), 0);
}
