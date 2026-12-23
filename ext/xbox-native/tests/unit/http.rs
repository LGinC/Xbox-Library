#[test]
fn encodes_path_and_form_values_without_splitting_parameters() {
    assert_eq!(super::encode("A+B &/汉-_."), "A%2BB%20%26%2F%E6%B1%89-_.");
}
