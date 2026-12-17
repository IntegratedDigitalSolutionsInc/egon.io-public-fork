output "ci_role_arns" {
  description = "For the repo variables AWS_PLAN_ROLE_ARN and AWS_APPLY_ROLE_ARN."
  value       = { for k, r in aws_iam_role.ci : k => r.arn }
}
